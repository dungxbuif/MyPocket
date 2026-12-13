import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Tags } from "lucide-react";

import { BaseButton } from "../atoms/BaseButton";
import { AnimatedAmount } from "../atoms/AnimatedAmount";
import { SectionTitle } from "../atoms/SectionTitle";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { TransactionItem } from "../molecules/TransactionItem";
import { WalletCard } from "../molecules/WalletCard";
import { categoryPresentationFor } from "../atoms/categoryPresentation";
import { fetchCategories, type Category } from "../../services/categories";
import { fetchTransactions, signedTransactionAmount, type Transaction } from "../../services/transactions";
import { isReportableTransaction } from "../../services/transactionLogic";
import { fetchWallets, type Wallet } from "../../services/wallets";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { accountMonthKey, formatAccountDateTime } from "../../services/accountTime";
import { buildWeekReportTotals } from "../../services/weekReport";
import { fetchMonthSummary, type MonthSummary } from "../../services/months";
import { monthLabel } from "../../services/monthJarLogic";
import { fetchMoneyInsider, type InsiderSummary } from "../../services/insider";
import { OverviewMoneyInsiderCard, OverviewReportCard } from "../molecules/OverviewReferenceCards";

export function OverviewPanel({ masked, refreshKey = 0 }: { masked: boolean; refreshKey?: number }) {
  const navigate = useNavigate();
  const timezone = useAccountTimezone();
  const month = accountMonthKey(new Date(), timezone);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [monthSummary, setMonthSummary] = useState<MonthSummary | null>(null);
  const [monthLoading, setMonthLoading] = useState(true);
  const [monthError, setMonthError] = useState(false);
  const [monthRetry, setMonthRetry] = useState(0);
  const [insider, setInsider] = useState<InsiderSummary | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([fetchWallets(), fetchTransactions(), fetchCategories()])
      .then(([nextWallets, nextTransactions, nextCategories]) => {
        if (cancelled) return;
        setWallets(nextWallets);
        setTransactions(nextTransactions);
        setCategories(nextCategories);
        setError("");
      })
      .catch(() => { if (!cancelled) setError("Không thể tải dữ liệu tổng quan."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [refreshKey]);

  useEffect(() => {
    let cancelled = false;
    setMonthLoading(true);
    fetchMonthSummary(month).then((value) => {
      if (cancelled) return;
      setMonthSummary(value);
      setMonthError(false);
    }).catch(() => { if (!cancelled) setMonthError(true); })
      .finally(() => { if (!cancelled) setMonthLoading(false); });
    return () => { cancelled = true; };
  }, [month, refreshKey, monthRetry]);

  useEffect(() => {
    let cancelled = false;
    setInsider(null);
    fetchMoneyInsider(month).then((value) => { if (!cancelled) setInsider(value); }).catch(() => { if (!cancelled) setInsider(null); });
    return () => { cancelled = true; };
  }, [month, refreshKey]);

  const walletNames = useMemo(() => new Map(wallets.map((wallet) => [wallet.id, wallet.name])), [wallets]);
  const categoryByID = useMemo(() => new Map(categories.map((category) => [category.id, category])), [categories]);
  const weekTotals = useMemo(
    () => buildWeekReportTotals(transactions, timezone),
    [transactions, timezone],
  );
  const recentExpenseSparkline = useMemo(() => {
    const byDay = new Map<string, number>();
    for (const tx of transactions) {
      if (tx.type !== "expense" || !isReportableTransaction(tx)) continue;
      const dayKey = tx.occurred_at.slice(0, 10);
      byDay.set(dayKey, (byDay.get(dayKey) ?? 0) + tx.amount);
    }
    return [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-10)
      .map(([, total]) => total);
  }, [transactions]);

  if (loading) return <StatusMessage>Đang tải tổng quan...</StatusMessage>;
  if (error) return <StatusMessage tone="danger">{error}</StatusMessage>;

  return (
    <>
      <SurfaceCard radius="reference" padding="lg">
        <SectionTitle title="Ví của tôi" action="Quản lý" onAction={() => void navigate({ to: "/account/wallets" })} />
        {wallets.length === 0 ? <StatusMessage variant="plain">Chưa có ví.</StatusMessage> : <div className="mt-3 divide-y divide-row">{wallets.slice(0, 3).map((wallet) => <WalletCard key={wallet.id} wallet={wallet} masked={masked} onActivate={() => void navigate({ to: "/account/wallets" })} />)}</div>}
      </SurfaceCard>

      {!monthLoading && !monthError && monthSummary ? <OverviewReportCard summary={monthSummary} week={weekTotals} sparkline={recentExpenseSparkline} masked={masked} onOpen={() => void navigate({ to: "/reports" })} /> : null}
      {insider ? <OverviewMoneyInsiderCard value={insider} masked={masked} onOpen={() => void navigate({ to: "/reports" })} /> : null}

      <SurfaceCard radius="reference" padding="lg">
        <SectionTitle title="Tổng kết tháng" action="Xem chi tiết" onAction={() => void navigate({ to: "/months/$month", params: { month } })} />
        {monthLoading ? <StatusMessage variant="plain">Đang tải tổng kết tháng...</StatusMessage> : null}
        {monthError ? <div className="space-y-2"><StatusMessage tone="danger" variant="plain">Không tải được tổng kết tháng.</StatusMessage><BaseButton variant="ghost" size="sm" onClick={() => setMonthRetry((value) => value + 1)}>Thử lại</BaseButton></div> : null}
        {!monthLoading && !monthError && monthSummary ? <>
          <Text size="sm" tone="secondary">{monthLabel(monthSummary.month)} · {monthSummary.is_complete ? "Đã hoàn tất" : "Đang diễn ra"}</Text>
          <div className="mt-3 grid grid-cols-2 gap-3"><MonthMetric label="Thu" amount={monthSummary.income} masked={masked} /><MonthMetric label="Chi" amount={monthSummary.expense} masked={masked} /></div>
          {monthSummary.note ? <Text size="sm" tone="secondary" className="mt-3 line-clamp-2">{monthSummary.note}</Text> : null}
          <BaseButton variant="ghost" size="sm" className="mt-2" onClick={() => void navigate({ to: "/jars", search: { month } })}>Hũ tháng</BaseButton>
        </> : null}
      </SurfaceCard>

      <SurfaceCard radius="reference" padding="lg">
        <SectionTitle title="Giao dịch gần đây" action="Xem tất cả" onAction={() => void navigate({ to: "/transactions" })} />
        {transactions.length === 0 ? <StatusMessage variant="plain">Chưa có giao dịch.</StatusMessage> : <div className="mt-3 space-y-2">{transactions.slice(0, 4).map((transaction) => {
          const category = transaction.category_id ? categoryByID.get(transaction.category_id) : undefined;
          const presentation = category ? categoryPresentationFor(category.system_key ?? category.icon_key) : { icon: Tags, tone: "categorySlate" as const };
          return <TransactionItem key={transaction.id} item={{ title: category?.name ?? (transaction.type === "income" ? "Khoản thu" : "Khoản chi"), metadata: [formatAccountDateTime(transaction.occurred_at, timezone), walletNames.get(transaction.wallet_id) ?? "Ví đã xóa", transaction.note].filter(Boolean).join(" · "), amount: signedTransactionAmount(transaction), kind: transaction.type, icon: presentation.icon, tone: presentation.tone }} onActivate={() => void navigate({ to: "/transactions" })} />;
        })}</div>}
      </SurfaceCard>
    </>
  );
}

function MonthMetric({ label, amount, masked }: { label: string; amount: number; masked: boolean }) {
  return (
    <div>
      <Text size="xs" tone="secondary">{label}</Text>
      <div className="mt-0.5">
        <AnimatedAmount amount={amount} masked={masked} size="sm" weight="bold" tone="ink" />
      </div>
    </div>
  );
}
