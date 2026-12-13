import { useEffect, useMemo, useRef, useState } from "react";
import {
  BaseBarChart,
  BaseCashflowWaterfallChart,
  BaseCategoryBreakdownChart,
  BaseDonutChart,
  BaseRatioGaugeChart,
  BaseTrendChart,
  type CategoryChartSlice,
  type TrendChartMode,
} from "../molecules/BaseCharts";
import { ReportCategoryRow } from "../molecules/ReportCategoryRow";
import { ReportDrilldownSheet, type ReportDrilldownRequest } from "../molecules/ReportDrilldownSheet";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { SectionTitle } from "../atoms/SectionTitle";
import { BaseButton } from "../atoms/BaseButton";
import { StatusMessage } from "../atoms/StatusMessage";
import { StatusBadge } from "../atoms/StatusBadge";
import { SegmentedControl } from "../atoms/SegmentedControl";
import { Progress } from "../atoms/Progress";
import { AnimatedAmount } from "../atoms/AnimatedAmount";
import { MotionReveal, MotionTabPanel } from "../atoms/MotionSection";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { accountMonthKey } from "../../services/accountTime";
import { formatVND } from "../utils/format";
import { fetchMoneyInsider, type InsiderSummary } from "../../services/insider";
import { fetchMonthlyReport, type MonthlyReport } from "../../services/monthlyReports";
import { fetchSavingsReport, type SavingsReport } from "../../services/savingsReports";
import { fetchWallets, type Wallet } from "../../services/wallets";
import { WalletScopeSelector } from "../molecules/WalletScopeSelector";
import { ReportPeriodPicker } from "../molecules/ReportPeriodPicker";
import { reportMonthLabel, resolveReportMonth } from "../../services/reportPeriod";

type ReportScope = { ownerID: string; month: string; walletID: string; granularity: "day" | "week" };
type ReportSnapshot = { scope: ReportScope; report: MonthlyReport; insider: InsiderSummary | null; wallets: Wallet[] };
type LoadState = { scopeKey: string; state: "loading" | "ready" | "error" };

type SavingsScope = { ownerID: string; month: string; walletID: string };
type SavingsSnapshot = { scope: SavingsScope; data: SavingsReport };
type SavingsLoadState = { scopeKey: string; state: "idle" | "loading" | "ready" | "error" };

function scopeKeyOf(scope: ReportScope) {
  return `${scope.ownerID}\u0000${scope.month}\u0000${scope.walletID}\u0000${scope.granularity}`;
}

function savingsKeyOf(scope: SavingsScope) {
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
  const [activeTab, setActiveTab] = useState<"cashflow" | "savings">("cashflow");
  const [granularity, setGranularity] = useState<"day" | "week">("day");
  const [overviewChartMode, setOverviewChartMode] = useState<"bars" | "waterfall">("bars");
  const [trendMode, setTrendMode] = useState<TrendChartMode>("area");
  const [categoryChartMode, setCategoryChartMode] = useState<"donut" | "treemap">("donut");
  const [drilldown, setDrilldown] = useState<ReportDrilldownRequest | null>(null);

  const [snapshot, setSnapshot] = useState<ReportSnapshot | null>(null);
  // Keep the latest owner-scoped wallet list at the top of the panel so the
  // WalletScopeSelector stays anchored above period/tabs just like mobile iOS,
  // while resetting immediately on prop-only owner switch.
  const [ownerWallets, setOwnerWallets] = useState<{ ownerID: string; items: Wallet[] }>({ ownerID, items: [] });
  // The selected wallet belongs to one authenticated owner. Keeping the owner
  // beside it means a prop-only owner switch reads an empty scope immediately,
  // before any effect can reset state or issue B's first request.
  const [walletScope, setWalletScope] = useState<{ ownerID: string; walletID: string }>({ ownerID, walletID: "" });
  const [loadState, setLoadState] = useState<LoadState>({ scopeKey: "", state: "loading" });
  const [retry, setRetry] = useState(0);
  const generationRef = useRef(0);

  const [savingsSnapshot, setSavingsSnapshot] = useState<SavingsSnapshot | null>(null);
  const [savingsLoadState, setSavingsLoadState] = useState<SavingsLoadState>({ scopeKey: "", state: "idle" });
  const [savingsRetry, setSavingsRetry] = useState(0);
  const savingsGenerationRef = useRef(0);

  const walletID = walletScope.ownerID === ownerID ? walletScope.walletID : "";
  const scopedWallets = ownerWallets.ownerID === ownerID ? ownerWallets.items : [];
  const scope: ReportScope = { ownerID, month, walletID, granularity };
  const scopeKey = scopeKeyOf(scope);
  // Render only data that was loaded for this exact owner/month/wallet scope.
  // A prop-only owner switch therefore paints the loading state on its first
  // commit instead of the previous owner's report, Insider or wallet rows.
  const scoped = snapshot && scopeKeyOf(snapshot.scope) === scopeKey ? snapshot : null;
  const status = loadState.scopeKey === scopeKey ? loadState.state : "loading";

  const selectedGoalWalletID = useMemo(() => {
    if (!walletID) return "";
    const selected = scopedWallets.find((wallet) => wallet.id === walletID);
    return selected?.type === "goal" ? selected.id : "";
  }, [scopedWallets, walletID]);

  const savingsScope: SavingsScope = { ownerID, month, walletID: selectedGoalWalletID };
  const savingsScopeKey = savingsKeyOf(savingsScope);
  const scopedSavings = savingsSnapshot && savingsKeyOf(savingsSnapshot.scope) === savingsScopeKey ? savingsSnapshot.data : null;
  const savingsStatus = savingsLoadState.scopeKey === savingsScopeKey ? savingsLoadState.state : "loading";

  const selectMonth = (next: string) => {
    if (next > currentMonth) return;
    setDrilldown(null);
    if (onMonthChange) onMonthChange(next);
    else setFallbackMonth(next);
  };

  useEffect(() => {
    setWalletScope((current) => current.ownerID === ownerID ? current : { ownerID, walletID: "" });
    setOwnerWallets((current) => current.ownerID === ownerID ? current : { ownerID, items: [] });
    setSnapshot((current) => current && current.scope.ownerID === ownerID ? current : null);
    setSavingsSnapshot((current) => current && current.scope.ownerID === ownerID ? current : null);
    setDrilldown(null);
  }, [ownerID]);

  useEffect(() => {
    const generation = ++generationRef.current;
    const requestScope: ReportScope = { ownerID, month, walletID, granularity };
    const requestKey = scopeKeyOf(requestScope);
    let cancelled = false;
    setLoadState({ scopeKey: requestKey, state: "loading" });
    Promise.allSettled([
      fetchMonthlyReport(month, { granularity, walletID: walletID || undefined }),
      fetchMoneyInsider(month, { walletID: walletID || undefined }),
      fetchWallets(),
    ]).then(([reportResult, insiderResult, walletsResult]) => {
      if (cancelled || generationRef.current !== generation) return;
      const loadedWallets = walletsResult.status === "fulfilled" ? walletsResult.value : [];
      if (walletsResult.status === "fulfilled") {
        setOwnerWallets({ ownerID, items: loadedWallets });
      }
      const next = reportResult.status === "fulfilled" ? reportResult.value : null;
      if (!next) {
        // A failed scope never paints another scope's snapshot around the
        // error banner; the gate above already hides it, and this drops it.
        setSnapshot((current) => current && scopeKeyOf(current.scope) === requestKey ? current : null);
        setLoadState({ scopeKey: requestKey, state: "error" });
        return;
      }
      setSnapshot({
        scope: requestScope,
        report: next,
        insider: insiderResult.status === "fulfilled" ? insiderResult.value : null,
        wallets: loadedWallets,
      });
      setLoadState({ scopeKey: requestKey, state: "ready" });
    });
    return () => { cancelled = true; };
  }, [ownerID, month, retry, walletID, granularity]);

  useEffect(() => {
    if (activeTab !== "savings") return;
    const generation = ++savingsGenerationRef.current;
    const requestScope: SavingsScope = { ownerID, month, walletID: selectedGoalWalletID };
    const requestKey = savingsKeyOf(requestScope);
    let cancelled = false;
    setSavingsLoadState({ scopeKey: requestKey, state: "loading" });
    fetchSavingsReport(month, selectedGoalWalletID || undefined)
      .then((data) => {
        if (cancelled || savingsGenerationRef.current !== generation) return;
        setSavingsSnapshot({ scope: requestScope, data });
        setSavingsLoadState({ scopeKey: requestKey, state: "ready" });
      })
      .catch(() => {
        if (cancelled || savingsGenerationRef.current !== generation) return;
        setSavingsSnapshot((current) => current && savingsKeyOf(current.scope) === requestKey ? current : null);
        setSavingsLoadState({ scopeKey: requestKey, state: "error" });
      });
    return () => { cancelled = true; };
  }, [activeTab, ownerID, month, selectedGoalWalletID, savingsRetry]);

  const walletNames = useMemo(
    () => new Map((scoped?.wallets ?? []).map((wallet) => [wallet.id, wallet.name])),
    [scoped?.wallets],
  );

  let cashflowContent;
  if (status === "loading") {
    cashflowContent = <StatusMessage>Đang tải báo cáo tháng...</StatusMessage>;
  } else if (status === "error" || !scoped || !scoped.report) {
    cashflowContent = (
      <div className="space-y-2">
        <StatusMessage tone="danger">Không thể tải báo cáo từ dữ liệu thật.</StatusMessage>
        <BaseButton variant="ghost" onClick={() => setRetry((value) => value + 1)}>Thử lại</BaseButton>
      </div>
    );
  } else {
    const { report, insider } = scoped;
    const max = Math.max(report.totals.income, report.totals.expense, 1);
    const bars = [Math.round(report.totals.income / max * 100), Math.round(report.totals.expense / max * 100)];
    const trend = report.series.map((point) => ({
      day: point.from.slice(0, 10) || point.label,
      label: granularity === "week" ? point.label : point.from.slice(8, 10) || point.label,
      income: point.income,
      expense: point.expense,
      net: point.net,
      transactionCount: point.transaction_count,
    }));
    const categorySlices: CategoryChartSlice[] = report.categories.map((category) => ({
      id: category.target_id || `${category.bucket}:${category.category_id ?? category.name}`,
      name: category.name,
      amount: category.amount,
      shareBps: category.share_bps,
      transactionCount: category.transaction_count,
    }));
    const savingsRatePercent = report.totals.income > 0
      ? ((report.totals.income - report.totals.expense) / report.totals.income) * 100
      : null;

    const openCategoryDrilldown = (slice: CategoryChartSlice) => {
      const matched = report.categories.find(
        (category) => (category.target_id || `${category.bucket}:${category.category_id ?? category.name}`) === slice.id,
      );
      setDrilldown({
        source: "monthly",
        title: slice.name,
        subtitle: `${reportMonthLabel(month)} · ${slice.transactionCount} giao dịch`,
        month,
        walletID: walletID || undefined,
        categoryID: matched?.category_id,
        snapshotID: report.snapshot_id || undefined,
        targetID: matched?.target_id || undefined,
        kind: "expense",
      });
    };

    cashflowContent = (
      <div className="space-y-4">
        <div className="space-y-4">
          <MotionReveal>
            <SurfaceCard radius="reference" padding="lg">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionTitle title="Tổng quan báo cáo" action={reportMonthLabel(month)} />
                {savingsRatePercent != null ? (
                  <StatusBadge
                    tone={savingsRatePercent >= 20 ? "success" : savingsRatePercent >= 0 ? "muted" : "danger"}
                    label={savingsRatePercent >= 0 ? `Giữ lại ${savingsRatePercent.toFixed(1)}%` : `Thâm hụt ${Math.abs(savingsRatePercent).toFixed(1)}%`}
                  />
                ) : null}
              </div>

              <div className="mt-3">
                <Text size="xs" tone="secondary">Chênh lệch thu–chi</Text>
                <div className="mt-0.5">
                  <AnimatedAmount
                    amount={report.totals.net}
                    masked={masked}
                    signed
                    size="2xl"
                    weight="extrabold"
                    tone={report.totals.net < 0 ? "danger" : "action"}
                  />
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2 text-center">
                <Metric label="Thu nhập" amount={report.totals.income} tone="action" masked={masked} />
                <Metric label="Chi tiêu" amount={report.totals.expense} tone="danger" masked={masked} />
              </div>

              <div className="mt-4">
                <SegmentedControl
                  size="sm"
                  ariaLabel="Chế độ biểu đồ tổng quan"
                  value={overviewChartMode}
                  options={[
                    { value: "bars", label: "Thu / Chi" },
                    { value: "waterfall", label: "Dòng tiền" },
                  ]}
                  onChange={setOverviewChartMode}
                />
              </div>

              {overviewChartMode === "bars" ? (
                <BaseBarChart
                  values={bars}
                  amounts={[report.totals.income, report.totals.expense]}
                  labels={["Thu nhập", "Chi tiêu"]}
                  dangerFrom={1}
                  label="Thu và chi trong tháng"
                  masked={masked}
                />
              ) : (
                <>
                  <div className="sr-only" role="img" aria-label={`Thu và chi trong tháng: ${bars.join(", ")}`} />
                  <BaseCashflowWaterfallChart
                    income={report.totals.income}
                    categories={categorySlices}
                    net={report.totals.net}
                    masked={masked}
                  />
                </>
              )}
            </SurfaceCard>
          </MotionReveal>

          <MotionReveal delay={0.04}>
            <SurfaceCard radius="reference" padding="lg">
              <SectionTitle title="Xu hướng chi tiêu" action={reportMonthLabel(month)} />
              <div className="mt-3 space-y-2">
                <SegmentedControl
                  size="sm"
                  ariaLabel="Kiểu biểu đồ xu hướng"
                  value={trendMode}
                  options={[
                    { value: "area", label: "Vùng" },
                    { value: "bar", label: "Cột" },
                    { value: "cumulative", label: "Tích lũy" },
                    { value: "heatmap", label: "Lịch nhiệt" },
                  ]}
                  onChange={(next) => {
                    setTrendMode(next);
                    if (next === "heatmap" && granularity === "week") {
                      setGranularity("day");
                    }
                  }}
                />
                {trendMode !== "heatmap" ? (
                  <SegmentedControl
                    size="sm"
                    ariaLabel="Độ phân giải thời gian"
                    value={granularity}
                    options={[
                      { value: "day", label: "Theo ngày" },
                      { value: "week", label: "Theo tuần" },
                    ]}
                    onChange={setGranularity}
                  />
                ) : null}
              </div>
              <BaseTrendChart points={trend} mode={trendMode} masked={masked} month={month} />
            </SurfaceCard>
          </MotionReveal>

          <MotionReveal delay={0.08}>
            <SurfaceCard radius="reference" padding="lg">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionTitle title="Theo nhóm" action={categorySlices.length ? `${categorySlices.length} danh mục` : undefined} />
              </div>
              {report.categories.length === 0 ? (
                <StatusMessage variant="plain">Chưa có giao dịch được tính vào báo cáo.</StatusMessage>
              ) : (
                <>
                  <div className="mt-3">
                    <SegmentedControl
                      size="sm"
                      ariaLabel="Kiểu biểu đồ danh mục"
                      value={categoryChartMode}
                      options={[
                        { value: "donut", label: "Vòng tròn" },
                        { value: "treemap", label: "Bản đồ khối" },
                      ]}
                      onChange={setCategoryChartMode}
                    />
                  </div>
                  <BaseCategoryBreakdownChart
                    categories={categorySlices}
                    mode={categoryChartMode}
                    masked={masked}
                    onSelect={openCategoryDrilldown}
                  />
                  <Text size="xs" tone="muted" className="mt-1">Chạm vào biểu đồ hoặc chọn "Xem giao dịch" để mở danh sách giao dịch thật.</Text>
                  <div className="mt-4 space-y-3">
                    {categorySlices.map((slice, index) => (
                      <ReportCategoryRow
                        key={slice.id}
                        name={slice.name}
                        amount={slice.amount}
                        shareBps={slice.shareBps}
                        transactionCount={slice.transactionCount}
                        colorIndex={index}
                        masked={masked}
                        onSelect={() => openCategoryDrilldown(slice)}
                      />
                    ))}
                  </div>
                </>
              )}
            </SurfaceCard>
          </MotionReveal>

          <div className="space-y-4">
            {insider ? (
              <MotionReveal delay={0.1}>
                <InsiderCard value={insider} masked={masked} />
              </MotionReveal>
            ) : null}

            <MotionReveal delay={0.12}>
              <SurfaceCard radius="reference" padding="lg">
                <SectionTitle title="Hoạt động trong tháng" />
                <Text size="sm" tone="secondary" className="mt-2">
                  {report.totals.transaction_count} giao dịch được tính vào báo cáo. Chuyển ví và điều chỉnh số dư không làm tăng thu/chi.
                </Text>
                <Text size="xs" tone="secondary" className="mt-3">
                  Số liệu được tính lại từ ledger theo múi giờ tài khoản; giao dịch chuyển ví và điều chỉnh số dư luôn bị loại khỏi tổng.
                </Text>
              </SurfaceCard>
            </MotionReveal>
          </div>
        </div>
      </div>
    );
  }

  let savingsContent;
  if (savingsStatus === "loading") {
    savingsContent = <StatusMessage>Đang tải báo cáo tiết kiệm...</StatusMessage>;
  } else if (savingsStatus === "error" || !scopedSavings) {
    savingsContent = (
      <div className="space-y-2">
        <StatusMessage tone="danger">Không thể tải báo cáo tiết kiệm.</StatusMessage>
        <BaseButton variant="ghost" onClick={() => setSavingsRetry((value) => value + 1)}>Thử lại</BaseButton>
      </div>
    );
  } else {
    const { goals, surplus } = scopedSavings;
    const goalMax = Math.max(goals.opening_balance, goals.closing_balance, 1);
    const surplusMax = Math.max(surplus.income, surplus.expense, 1);
    const surplusRate = surplus.savings_rate_bps == null ? null : surplus.savings_rate_bps / 100;

    savingsContent = (
      <div className="space-y-4">
        <MotionReveal>
          <SurfaceCard radius="reference" padding="lg">
            <SectionTitle title="Thặng dư tài khoản" action={reportMonthLabel(month)} />
            {surplusRate != null ? (
              <div className="mt-2">
                <BaseRatioGaugeChart percent={Math.max(0, surplusRate)} label="Tỷ lệ tiết kiệm" invertZones />
              </div>
            ) : (
              <Text size="sm" tone="secondary" className="mt-2">Chưa có thu nhập để tính tỷ lệ tiết kiệm.</Text>
            )}
            <BaseBarChart
              values={[Math.round(surplus.income / surplusMax * 100), Math.round(surplus.expense / surplusMax * 100)]}
              amounts={[surplus.income, surplus.expense]}
              labels={["Thu nhập", "Chi tiêu"]}
              dangerFrom={1}
              label="Thặng dư thu chi"
              masked={masked}
              height={150}
            />
            <div className="mt-4 grid grid-cols-2 gap-2 text-center">
              <Metric label="Thu nhập" amount={surplus.income} tone="action" masked={masked} />
              <Metric label="Chi tiêu" amount={surplus.expense} tone="danger" masked={masked} />
              <div className="col-span-2">
                <Metric label="Thặng dư" amount={surplus.net} tone="ink" masked={masked} size="base" />
              </div>
            </div>
            <div className="mt-3 flex items-center justify-between gap-2">
              <Text size="xs" tone="secondary">{surplus.transaction_count} giao dịch trong kỳ</Text>
              <BaseButton
                variant="ghost"
                size="sm"
                onClick={() => setDrilldown({
                  source: "savings",
                  title: "Giao dịch thặng dư",
                  subtitle: `${reportMonthLabel(month)} · ${surplus.transaction_count} giao dịch`,
                  month,
                  section: "surplus",
                })}
              >
                Xem giao dịch
              </BaseButton>
            </div>
          </SurfaceCard>
        </MotionReveal>

        <MotionReveal delay={0.05}>
          <SurfaceCard radius="reference" padding="lg">
            <SectionTitle title="Tổng quan ví mục tiêu" action={`${goals.items.length} ví`} />
            <BaseBarChart
              values={[Math.round(goals.opening_balance / goalMax * 100), Math.round(goals.closing_balance / goalMax * 100)]}
              amounts={[goals.opening_balance, goals.closing_balance]}
              labels={["Đầu kỳ", "Cuối kỳ"]}
              label="Biến động số dư ví mục tiêu"
              masked={masked}
              height={156}
            />
            <div className="mt-4 grid grid-cols-2 gap-2 text-center">
              <Metric label="Nạp vào" amount={goals.deposits} tone="action" masked={masked} />
              <Metric label="Rút ra" amount={goals.withdrawals} tone="danger" masked={masked} />
              <div className="col-span-2">
                <Metric label="Thay đổi ròng" amount={goals.net_change} tone="ink" masked={masked} size="base" />
              </div>
            </div>
            <div className="mt-4 space-y-3">
              {goals.items.length === 0 ? (
                <StatusMessage variant="plain">Chưa có ví mục tiêu nào trong kỳ này.</StatusMessage>
              ) : (
                goals.items.map((goal) => {
                  const pct = Math.max(0, Math.min(100, goal.progress_bps / 100));
                  return (
                    <SurfaceCard key={goal.wallet_id} padding="sm" tone="muted" elevation="flat">
                      <div className="flex items-center justify-between gap-2">
                        <Text weight="bold" className="truncate">{goal.name}</Text>
                        <StatusBadge
                          tone={goal.reached ? "success" : "muted"}
                          label={goal.reached ? "Đạt mục tiêu" : `${pct.toFixed(1)}%`}
                        />
                      </div>
                      <div className="mt-2 flex items-baseline justify-between gap-2">
                        <AnimatedAmount amount={goal.closing_balance} masked={masked} size="base" weight="extrabold" tone="heading" />
                        {goal.target_amount != null ? (
                          <Text size="xs" tone="secondary">Mục tiêu {masked ? "••••••" : formatVND(goal.target_amount)}</Text>
                        ) : null}
                      </div>
                      <div className="mt-2">
                        <Progress value={pct} label={`Tiến độ ${goal.name}`} />
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <Text size="xs" tone="secondary">{goal.transaction_count} giao dịch</Text>
                        <BaseButton
                          variant="ghost"
                          size="sm"
                          onClick={() => setDrilldown({
                            source: "savings",
                            title: goal.name,
                            subtitle: `${reportMonthLabel(month)} · ${goal.transaction_count} giao dịch`,
                            month,
                            walletID: goal.wallet_id,
                            section: "goals",
                          })}
                        >
                          Xem giao dịch
                        </BaseButton>
                      </div>
                    </SurfaceCard>
                  );
                })
              )}
            </div>
          </SurfaceCard>
        </MotionReveal>
      </div>
    );
  }

  const wallets = activeTab === "savings"
    ? scopedWallets.filter((wallet) => wallet.type === "goal")
    : scopedWallets;

  return (
    <div className="space-y-3">
      <WalletScopeSelector wallets={wallets}
        selectedID={activeTab === "savings" ? (selectedGoalWalletID || null) : (walletID || null)}
        onSelect={(id) => {
          setDrilldown(null);
          setWalletScope({ ownerID, walletID: id ?? "" });
        }}
      />
      <ReportPeriodPicker month={month} currentMonth={currentMonth} onChange={selectMonth} />
      <SegmentedControl
        ariaLabel="Phân hệ báo cáo"
        value={activeTab}
        options={[
          { value: "cashflow", label: "Thu chi & Xu hướng" },
          { value: "savings", label: "Tiết kiệm & Mục tiêu" },
        ]}
        onChange={(next) => {
          setDrilldown(null);
          setActiveTab(next);
        }}
      />
      <MotionTabPanel panelKey={activeTab}>
        {activeTab === "cashflow" ? cashflowContent : savingsContent}
      </MotionTabPanel>

      {drilldown ? (
        <ReportDrilldownSheet
          ownerID={ownerID}
          request={drilldown}
          timezone={timezone}
          walletNames={walletNames}
          masked={masked}
          onClose={() => setDrilldown(null)}
        />
      ) : null}
    </div>
  );
}

function InsiderCard({ value, masked }: { value: InsiderSummary; masked: boolean }) {
  const change = value.expense_change_bps == null ? "chưa có kỳ gốc" : `${value.expense_change_bps >= 0 ? "+" : ""}${(value.expense_change_bps / 100).toFixed(1)}%`;
  const ratioPercent = value.spending_income_ratio_bps == null ? null : value.spending_income_ratio_bps / 100;
  const ratio = ratioPercent == null ? "Chưa có thu nhập để tính tỷ lệ" : `Chi/thu ${ratioPercent.toFixed(1)}%`;
  const changePercentage = value.expense_change_bps == null ? null : value.expense_change_bps / 100;
  const changeColor = value.expense_change_bps == null
    ? "var(--color-line)"
    : value.expense_change_bps > 0
      ? "var(--color-danger)"
      : value.expense_change_bps < 0
        ? "var(--color-action)"
        : "var(--color-secondary)";

  const maxTopCategory = Math.max(1, ...value.top_categories.map((cat) => cat.amount));

  return (
    <SurfaceCard radius="reference" padding="lg">
      <SectionTitle title="Money Insider" action={value.estimated ? "Ước tính" : "Từ ledger thật"} />
      <Text size="sm" tone="secondary" className="mt-2">
        {value.expense_delta > 0
          ? `Chi tiêu tăng ${change} so với kỳ trước.`
          : value.expense_delta < 0
            ? `Chi tiêu giảm ${change.replace("+", "")} so với kỳ trước.`
            : "Chi tiêu không đổi so với kỳ trước."}{" "}
        Trung bình {masked ? "••••••" : formatVND(value.average_daily_expense)}/ngày trong {value.days_considered} ngày.
      </Text>

      <div className="mt-3 space-y-3">
        <div className="flex flex-col items-center">
          <Text size="xs" tone="secondary" className="self-start">Tỷ lệ chi trên thu</Text>
          <Text size="sm" tone="secondary" className="mt-1 self-start">{ratio}</Text>
          {ratioPercent != null ? (
            <div className="mt-1 w-full">
              <BaseRatioGaugeChart percent={ratioPercent} label="Chi / Thu" height={144} />
            </div>
          ) : null}
        </div>
        <div className="border-t border-line pt-3">
          <Text size="xs" tone="secondary">So với kỳ trước</Text>
          {changePercentage != null ? (
            <BaseDonutChart
              shares={[{ name: "So với kỳ trước", value: Math.min(100, Math.abs(changePercentage)), color: changeColor }]}
              center={`${changePercentage.toFixed(1)}%`}
              centerSubtitle="Biến động"
            />
          ) : (
            <Text size="xs" tone="muted" className="mt-2">Chưa có dữ liệu kỳ trước để so sánh.</Text>
          )}
        </div>
      </div>

      <div className="mt-4 space-y-2.5">
        <Text weight="semibold" size="sm">Top danh mục</Text>
        {value.top_categories.length === 0 ? (
          <Text size="sm" tone="secondary">Chưa có khoản chi.</Text>
        ) : (
          value.top_categories.map((category) => (
            <div key={`${category.category_id ?? "none"}:${category.name}`} className="space-y-1">
              <div className="flex items-center justify-between gap-3">
                <Text size="sm" className="truncate">{category.name}</Text>
                <AnimatedAmount amount={category.amount} masked={masked} size="sm" weight="semibold" tone="ink" />
              </div>
              <Progress value={(category.amount / maxTopCategory) * 100} label={`Tỷ lệ ${category.name}`} />
            </div>
          ))
        )}
      </div>

      <div className="mt-4 space-y-2">
        <Text weight="semibold" size="sm">Top khoản chi</Text>
        {value.top_expenses.length === 0 ? (
          <Text size="sm" tone="secondary">Chưa có khoản chi.</Text>
        ) : (
          value.top_expenses.map((row) => (
            <div key={row.id} className="flex items-center justify-between gap-3 border-b border-line pb-2 last:border-b-0 last:pb-0">
              <div className="min-w-0">
                <Text size="sm" className="truncate">{row.category_name || "Khoản chi"}</Text>
                <Text size="xs" tone="secondary" className="truncate">{row.wallet_name || "Ví"}</Text>
              </div>
              <AnimatedAmount amount={row.amount} masked={masked} size="sm" weight="semibold" tone="danger" />
            </div>
          ))
        )}
      </div>
    </SurfaceCard>
  );
}

function Metric({ label, amount, tone, masked, size = "sm" }: { label: string; amount: number; tone: "danger" | "action" | "ink"; masked: boolean; size?: "xs" | "sm" | "base" }) {
  return (
    <SurfaceCard padding="sm" tone="muted" elevation="flat">
      <Text size="xs" tone="secondary">{label}</Text>
      <div className="mt-1">
        <AnimatedAmount amount={amount} masked={masked} size={size} weight="bold" tone={tone} />
      </div>
    </SurfaceCard>
  );
}
