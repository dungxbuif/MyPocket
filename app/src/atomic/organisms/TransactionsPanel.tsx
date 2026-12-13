import { MoreHorizontal, Search } from "lucide-react";
import { BaseCheckbox } from "../atoms/BaseCheckbox";
import { BaseModal } from "../atoms/BaseModal";
import { BaseSelect, BaseTextInput, FormField } from "../atoms/FormField";
import { Divider } from "../atoms/Divider";
import { DateField } from "../molecules/DateField";
import { useEffect, useMemo, useState } from "react";

import { BaseButton } from "../atoms/BaseButton";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { TransactionItem } from "../molecules/TransactionItem";
import { formatVND } from "../utils/format";
import { QuickAddSheet } from "./QuickAddSheet";
import { categoryPresentationFor } from "../atoms/categoryPresentation";
import { Tags } from "lucide-react";
import { fetchCategories, type Category } from "../../services/categories";
import { deleteTransactions, fetchTransactions, signedTransactionAmount, type Transaction } from "../../services/transactions";
import { isReportableTransaction } from "../../services/transactionLogic";
import { canLinkExistingTransactionTravel } from "../../services/travel";
import { fetchWallets, type Wallet } from "../../services/wallets";
import { readSession } from "../../services/auth";
import { openQuickAddReadCache, purgeQuickAddReadCacheForOwner } from "../../services/quickAddReadCache";
import type { OfflineOutboxRow } from "../../services/offlineOutbox";
import { projectTransactionLedger } from "../../services/transactionLedgerProjection";
import { dateKeyAt, todayDateKey, weekDateRange } from "../../services/accountTime";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { ScreenHeader } from "../molecules/ScreenHeader";
import { LedgerPeriodSelector, type LedgerPeriodMode } from "../molecules/LedgerPeriodSelector";
import { filterLedgerTransactions, ledgerRangeForWallet } from "../../services/transactionLedger";
import { searchTransactions } from "../../services/transactionSearch";
import { WalletDetailPanel } from "./SavingsWalletPanel";
import { WalletAdjustmentSheet } from "./WalletAdjustmentSheet";
import { WalletScopeSelector } from "../molecules/WalletScopeSelector";
import { CreditWalletPanel } from "./CreditWalletPanel";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { transactionsSearch, walletIDFromTransactionsSearch } from "../../services/walletNavigation";

const COPY = { title: "Giao dịch", loading: "Đang tải giao dịch...", empty: "Chưa có giao dịch. Dùng nút + để ghi khoản thu hoặc chi đầu tiên.", noMatch: "Không có giao dịch trong phạm vi đã chọn.", error: "Không thể tải giao dịch.", retry: "Thử lại", searchField: "Từ khóa tìm kiếm", searchType: "Loại", searchCategory: "Danh mục", searchAll: "Tất cả", searchPrompt: "Tìm giao dịch", searchPromptDetail: "Nhập từ khóa hoặc chọn loại/danh mục trong phạm vi đang chọn.", searchEmpty: "Không có kết quả", searchEmptyDetail: "Không có giao dịch nào khớp trong phạm vi đang chọn.", searchClear: "Xóa tìm kiếm", searchClose: "Đóng" } as const;

type TransactionGroup = { key: string; label: string; rows: Transaction[] };
type BulkResult = { succeeded: string[]; failed: string[] };

// `search=1` in the URL opens search mode (deep link/refresh reopens it, and
// the header navigates with the same flag). The raw value may still carry the
// JSON quotes an older build serialized (`?search=%221%22`), so strip one
// surrounding quote pair before comparing. Mirrors the router's
// `normalizeTransactionsSearchFlag` without importing the router (the router
// imports this panel tree and a circular import would risk stale module state).
export function transactionsSearchOpen(searchString: string): boolean {
  const raw = new URLSearchParams(searchString.startsWith("?") ? searchString.slice(1) : searchString).get("search");
  if (raw === null) return false;
  const trimmed = raw.trim();
  const unquoted = trimmed.length >= 2 && trimmed.startsWith("\"") && trimmed.endsWith("\"") ? trimmed.slice(1, -1) : trimmed;
  return unquoted === "1";
}

function groupLabel(key: string, timezone:string): string {
  const today = todayDateKey(timezone);
  const yesterdayDate = new Date(`${today}T12:00:00Z`);
  yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
  const yesterday = yesterdayDate.toISOString().slice(0,10);
  if (key === today) return "Hôm nay";
  if (key === yesterday) return "Hôm qua";
  const [year, month, day] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("vi-VN", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day, 12)));
}

export function TransactionsPanel({ refreshKey = 0, ownerID = "", queueRows = [], onChanged, onQueueChanged }: { refreshKey?: number; ownerID?: string; queueRows?: readonly OfflineOutboxRow[]; onChanged: () => void; onQueueChanged?: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const timezone=useAccountTimezone();
  const [menu, setMenu] = useState(false), [period, setPeriod] = useState(false), [byCategory, setByCategory] = useState(false);
  const [from, setFrom] = useState(""), [to, setTo] = useState("");
  const [draftFrom, setDraftFrom] = useState(""), [draftTo, setDraftTo] = useState("");
  const [periodMode, setPeriodMode] = useState<LedgerPeriodMode>("week");
  const [weekOffset, setWeekOffset] = useState(0);
  const [walletFilter, setWalletFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchType, setSearchType] = useState("");
  const [searchCategoryID, setSearchCategoryID] = useState("");
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [editingQueuedCreateRowID, setEditingQueuedCreateRowID] = useState<string | null>(null);
  const [duplicating, setDuplicating] = useState<Transaction | null>(null);
  const [creatingTransfer, setCreatingTransfer] = useState(false);
  const [creatingAdjustment, setCreatingAdjustment] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIDs, setSelectedIDs] = useState<string[]>([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkError, setBulkError] = useState("");
  const [bulkResult, setBulkResult] = useState<BulkResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [snapshotAt, setSnapshotAt] = useState<number | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const startingSession = readSession();
    const sameOwner = () => {
      const current = readSession();
      return !!ownerID && current?.user.id === ownerID && current.sessionInstanceID === startingSession?.sessionInstanceID;
    };
    setTransactions([]);
    setWallets([]);
    setCategories([]);
    setSnapshotAt(null);
    setLoading(true);
    setError("");
    if (!sameOwner()) { setLoading(false); return () => { cancelled = true; }; }
    void (async () => {
      let cache: Awaited<ReturnType<typeof openQuickAddReadCache>> | null = null;
      let paintedFromCache = false;
      try {
        cache = await openQuickAddReadCache({ ownerId: ownerID });
        if (cancelled || !sameOwner()) { await cache.close().catch(() => undefined); return; }
        const [ledger, cachedWallets, cachedCategories] = await Promise.all([
          cache.load("transactions"), cache.load("wallets"), cache.load("categories"),
        ]);
        if (cancelled || !sameOwner()) { await cache.close().catch(() => undefined); return; }
        if (ledger) {
          setTransactions([...ledger.data]);
          setWallets([...(cachedWallets?.data ?? [])]);
          setCategories([...(cachedCategories?.data ?? [])]);
          setSnapshotAt(ledger.cachedAt);
          setLoading(false);
          paintedFromCache = true;
        }
      } catch {
        // A missing or corrupt local snapshot never becomes a substitute for
        // an authenticated server read.
      }
      try {
        const [nextTransactions, nextWallets, nextCategories] = await Promise.all([fetchTransactions(), fetchWallets(), fetchCategories()]);
        if (cancelled || !sameOwner()) return;
        setTransactions(nextTransactions);
        setWallets(nextWallets);
        setCategories(nextCategories);
        setSnapshotAt(null);
        setError("");
        setLoading(false);
        if (cache) {
          const savedAt = Date.now();
          await Promise.allSettled([
            cache.save("transactions", nextTransactions, savedAt),
            cache.save("wallets", nextWallets, savedAt),
            cache.save("categories", nextCategories, savedAt),
          ]);
          if (!sameOwner()) await purgeQuickAddReadCacheForOwner(ownerID).catch(() => undefined);
        }
      } catch {
        if (!cancelled && sameOwner() && !paintedFromCache) setError(COPY.error);
      } finally {
        if (!cancelled && sameOwner()) setLoading(false);
        await cache?.close().catch(() => undefined);
      }
    })();
    return () => { cancelled = true; };
  }, [ownerID, refreshKey, localRefresh]);

  useEffect(() => {
    const requestedWalletID = walletIDFromTransactionsSearch(location.searchStr);
    setWalletFilter(current => current === requestedWalletID ? current : requestedWalletID);
    setWeekOffset(0);
    setPeriodMode("week");
  }, [location.searchStr]);

  const walletNames = useMemo(() => new Map(wallets.map((wallet) => [wallet.id, wallet.name])), [wallets]);
  const projection = useMemo(() => projectTransactionLedger(transactions, queueRows, ownerID), [transactions, queueRows, ownerID]);
  const projectedCreateIDs = useMemo(() => new Set(queueRows.filter(row => row.ownerId === ownerID && row.operation === "transaction.create" && typeof row.body.id === "string" && !transactions.some(serverRow => serverRow.id === row.body.id)).map(row => row.body.id as string)), [queueRows, transactions, ownerID]);
  const categoryByID = useMemo(() => new Map(categories.map((category) => [category.id, category])), [categories]);
  const selectedWallet = wallets.find(wallet => wallet.id === walletFilter);
  const isGoalWallet = selectedWallet?.type === "goal";
  const isCreditWallet = selectedWallet?.type === "credit";
  const periodRange = periodMode === "week" ? weekDateRange(todayDateKey(timezone), weekOffset) : { start: from, end: to };
  const effectiveRange = ledgerRangeForWallet(selectedWallet?.type, periodRange);
  const visible = useMemo(() => filterLedgerTransactions([...projection.rows], walletFilter, effectiveRange, timezone), [projection.rows, walletFilter, effectiveRange?.start, effectiveRange?.end, timezone]);
  // Search mode is URL-driven (`search=1`) so a deep link or refresh reopens it.
  const searchOpen = transactionsSearchOpen(location.searchStr);
  const searchAvailable = searchOpen && !selectionMode && !isGoalWallet && !isCreditWallet;
  const trimmedQuery = searchQuery.trim();
  const hasSearchFilter = !!trimmedQuery || !!searchType || !!searchCategoryID;
  // Pure local search over the already loaded owner-scoped rows for the current
  // wallet/period scope; the period summary above stays unfiltered, like native.
  const searchResults = useMemo(
    () => searchAvailable ? searchTransactions(visible, { query: searchQuery, type: searchType, categoryID: searchCategoryID, ownerID: ownerID || null }, { categories, wallets }) : [],
    [searchAvailable, visible, searchQuery, searchType, searchCategoryID, ownerID, categories, wallets],
  );
  const searchScopeLabel = `${walletFilter ? walletNames.get(walletFilter) ?? "Ví đã chọn" : "Tổng cộng"} · ${periodRange.start || "…"} → ${periodRange.end || "…"}`;
  const clearSearch = () => { setSearchQuery(""); setSearchType(""); setSearchCategoryID(""); };
  const closeSearch = () => {
    clearSearch();
    if (searchOpen) void navigate({ to: "/transactions", search: { ...transactionsSearch(walletFilter) } });
  };
  const openCustomPeriod = () => { setDraftFrom(from); setDraftTo(to); setPeriod(true); };
  const selectPeriodMode = (mode: LedgerPeriodMode) => {
    if (mode === "custom") { openCustomPeriod(); return; }
    setWeekOffset(0);
    setPeriodMode("week");
  };
  const selectWallet = (id: string) => { setWalletFilter(id); setWeekOffset(0); setPeriodMode("week"); void navigate({ to: "/transactions", search: { ...transactionsSearch(id), ...(searchOpen ? { search: "1" } : {}) } }); };
  const toggleSelected = (id: string) => setSelectedIDs(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  const leaveSelectionMode = () => { setSelectionMode(false); setSelectedIDs([]); setBulkError(""); };
  const bulkDelete = async () => {
    if (snapshotAt !== null || bulkDeleting || selectedIDs.length === 0 || selectedIDs.length > 100 || selectedIDs.some(id => projection.pendingIds.has(id) || projectedCreateIDs.has(id)) || !window.confirm(`Xóa ${selectedIDs.length} giao dịch đã chọn?`)) return;
    const attempted = [...selectedIDs];
    try {
      setBulkDeleting(true);
      setBulkError("");
      await deleteTransactions({ transaction_ids: attempted });
      setBulkResult({ succeeded: attempted, failed: [] });
      leaveSelectionMode();
      setLocalRefresh(value => value + 1);
      onChanged();
    } catch {
      setBulkResult({ succeeded: [], failed: attempted });
      setBulkError("Không thể xóa các giao dịch đã chọn. Không dòng nào bị xóa.");
    } finally { setBulkDeleting(false); }
  };
  const groups = useMemo<TransactionGroup[]>(() => {
    const rows = searchAvailable ? searchResults : visible;
    const byDate = new Map<string, Transaction[]>();
    rows.forEach((transaction) => {
      const key = byCategory ? transaction.category_id ?? transaction.type : dateKeyAt(transaction.occurred_at,timezone);
      byDate.set(key, [...(byDate.get(key) ?? []), transaction]);
    });
    return [...byDate.entries()].map(([key, rows]) => ({ key, label: byCategory ? categoryByID.get(key)?.name ?? (key === "income" ? "Khoản thu" : "Khoản chi") : groupLabel(key,timezone), rows }));
  }, [searchAvailable, searchResults, visible, byCategory, categoryByID,timezone]);
  const transactionLabel = (id: string) => {
    const transaction = transactions.find(item => item.id === id);
    if (!transaction) return id;
    return categoryByID.get(transaction.category_id ?? "")?.name ?? (transaction.type === "income" ? "Khoản thu" : "Khoản chi");
  };

  // WEB-TRAVEL-MANUAL-LINK-20261210: the parent decides whether the open row
  // may perform the online-only travel link — never the sheet itself — so the
  // snapshot/pending/provisional fences ride the same evidence the ledger
  // painted from. Editing is only ever live when snapshotAt cleared, and a
  // queued-create row is only a projected client identity while its runtime
  // row is still open.
  const editingTravelLinkEligible = editing !== null && canLinkExistingTransactionTravel({
    ownerID,
    transaction: editing,
    fromLiveLedger: snapshotAt === null,
    pendingIDs: projection.pendingIds,
    provisionalCreateIDs: projectedCreateIDs,
    provisionalCreate: editingQueuedCreateRowID !== null,
  });

  const scopeBalance = selectedWallet
    ? selectedWallet.current_balance
    : wallets.filter((wallet) => wallet.is_in_total).reduce((sum, wallet) => sum + wallet.current_balance, 0);
  const periodIncome = visible.filter((item) => item.type === "income" && isReportableTransaction(item)).reduce((sum, item) => sum + item.amount, 0);
  const periodExpense = visible.filter((item) => item.type === "expense" && isReportableTransaction(item)).reduce((sum, item) => sum + item.amount, 0);
  const periodNet = periodIncome - periodExpense;

  return (
    <section className="space-y-3">
      <ScreenHeader
        leading={
          <WalletScopeSelector
            wallets={wallets}
            selectedID={walletFilter || null}
            onSelect={id => selectWallet(id ?? "")}
            onAdd={() => void navigate({ to: "/account/wallets" })}
            onEdit={() => void navigate({ to: "/account/wallets" })}
          />
        }
        action={
          <>
            {!isGoalWallet && !isCreditWallet && !searchAvailable ? (
              <BaseButton variant="chip" size="sm" aria-label="Tìm giao dịch" onClick={() => void navigate({ to: "/transactions", search: { ...(walletFilter ? { wallet_id: walletFilter } : {}), search: "1" } })}>
                <Search size={18} />
              </BaseButton>
            ) : null}
            <BaseButton variant="chip" size="sm" aria-label="Tùy chọn giao dịch" onClick={() => setMenu(true)}>
              <MoreHorizontal size={20} />
            </BaseButton>
          </>
        }
      />
      {!isGoalWallet && !isCreditWallet && wallets.length > 0 ? (
        <SurfaceCard radius="reference" padding="md">
          <Text size="xs" tone="secondary">Số dư</Text>
          <Text numeric size="xl" weight="extrabold" tone="heading" className="mt-0.5">{formatVND(scopeBalance)}</Text>
        </SurfaceCard>
      ) : null}
      {!isGoalWallet && !isCreditWallet ? <LedgerPeriodSelector mode={periodMode} range={periodRange} weekOffset={weekOffset} onModeChange={selectPeriodMode} onPreviousWeek={() => setWeekOffset(value => value - 1)} onNextWeek={() => setWeekOffset(value => Math.min(value + 1, 0))} onEditCustom={openCustomPeriod} /> : null}
      {searchAvailable ? <SurfaceCard tone="form" padding="md"><div className="space-y-3"><FormField label={COPY.searchField}><BaseTextInput aria-label={COPY.searchField} value={searchQuery} placeholder="Tên danh mục, ghi chú, người, ví, hũ hoặc số tiền" onChange={(event) => setSearchQuery(event.target.value)} /></FormField><FormField label={COPY.searchType}><BaseSelect aria-label={COPY.searchType} value={searchType} onChange={(event) => setSearchType(event.target.value)}><option value="">{COPY.searchAll}</option><option value="expense">Khoản chi</option><option value="income">Khoản thu</option><option value="adjustment">Điều chỉnh số dư</option></BaseSelect></FormField><FormField label={COPY.searchCategory}><BaseSelect aria-label={COPY.searchCategory} value={searchCategoryID} onChange={(event) => setSearchCategoryID(event.target.value)}><option value="">{COPY.searchAll}</option>{categories.filter(category => category.is_active !== false).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</BaseSelect></FormField><Text size="xs" tone="secondary">Phạm vi: {searchScopeLabel}. Tìm kiếm chỉ chạy trên dữ liệu đã tải, không gọi máy chủ.</Text><div className="flex justify-between gap-2"><BaseButton variant="ghost" size="sm" disabled={!hasSearchFilter} onClick={clearSearch}>{COPY.searchClear}</BaseButton><BaseButton variant="ghost" size="sm" onClick={closeSearch}>{COPY.searchClose}</BaseButton></div></div></SurfaceCard> : null}
      {selectionMode ? <SurfaceCard tone="form" padding="sm"><div className="flex items-center justify-between gap-3"><Text size="sm">Đã chọn {selectedIDs.length}/100</Text><div className="flex gap-2"><BaseButton variant="ghost" size="sm" disabled={bulkDeleting} onClick={leaveSelectionMode}>Hủy</BaseButton><BaseButton size="sm" loading={bulkDeleting} disabled={selectedIDs.length === 0 || selectedIDs.length > 100 || selectedIDs.some(id => projection.pendingIds.has(id) || projectedCreateIDs.has(id))} onClick={() => void bulkDelete()}>Xóa</BaseButton></div></div>{bulkError ? <StatusMessage tone="danger">{bulkError}</StatusMessage> : <Text size="xs" tone="secondary" className="mt-1">Không thể chọn giao dịch đang chờ đồng bộ, chuyển ví hoặc điều chỉnh số dư.</Text>}</SurfaceCard> : null}
      {bulkResult ? <StatusMessage tone={bulkResult.failed.length > 0 ? "danger" : "muted"}>{bulkResult.succeeded.length > 0 ? `Đã xử lý ${bulkResult.succeeded.length} giao dịch: ${bulkResult.succeeded.map(transactionLabel).join(" · ")}.` : `Chưa xóa được ${bulkResult.failed.length} giao dịch: ${bulkResult.failed.map(transactionLabel).join(" · ")}.`}</StatusMessage> : null}
      {loading ? <StatusMessage>{COPY.loading}</StatusMessage> : null}
      {snapshotAt !== null && !loading ? <StatusMessage>{`Đang hiển thị dữ liệu lưu gần nhất lúc ${new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short", timeZone: timezone }).format(new Date(snapshotAt))}. Hãy kết nối mạng và tải lại để xem bản mới nhất.`}</StatusMessage> : null}
      {projection.hasPending && !loading ? <StatusMessage>Thay đổi giao dịch đang chờ đồng bộ. Sổ và tổng tiền hiển thị tạm tính; máy chủ chưa xác nhận.</StatusMessage> : null}
      {error ? <StatusMessage tone="danger">{COPY.error}</StatusMessage> : null}
      {isGoalWallet && !loading && !error && selectedWallet ? <WalletDetailPanel embedded wallet={selectedWallet} transactions={transactions} categories={categories} onBack={() => selectWallet("")} onChanged={() => { setLocalRefresh(value => value + 1); onChanged(); }} onQueueChanged={onQueueChanged} /> : null}
      {isCreditWallet && !loading && !error && selectedWallet ? <CreditWalletPanel wallet={selectedWallet} wallets={wallets} categories={categories} onChanged={() => { setLocalRefresh(value => value + 1); onChanged(); }} /> : null}
      {!isGoalWallet && !isCreditWallet && !loading && !error && projection.rows.length > 0 ? (
        <SurfaceCard radius="reference" padding="md">
          <div className="grid grid-cols-2 gap-3 pb-3">
            <div>
              <Text size="xs" tone="secondary">Tiền vào</Text>
              <Text tone="action" numeric weight="bold" className="mt-0.5">+{formatVND(periodIncome)}</Text>
            </div>
            <div className="text-right">
              <Text size="xs" tone="secondary">Tiền ra</Text>
              <Text tone="danger" numeric weight="bold" className="mt-0.5">-{formatVND(periodExpense)}</Text>
            </div>
          </div>
          <Divider />
          <div className="flex items-center justify-between py-2.5">
            <Text size="sm" tone="secondary">Chênh lệch</Text>
            <Text numeric weight="bold">{periodNet > 0 ? `+${formatVND(periodNet)}` : formatVND(periodNet)}</Text>
          </div>
          <Divider />
          <div className="pt-2 text-center">
            <BaseButton variant="ghost" size="sm" onClick={() => void navigate({ to: "/reports" })}>Xem báo cáo</BaseButton>
          </div>
        </SurfaceCard>
      ) : null}
      {!isGoalWallet && !isCreditWallet && !loading && !error && !searchAvailable && visible.length === 0 ? <StatusMessage variant="plain">{transactions.length === 0 ? COPY.empty : COPY.noMatch}</StatusMessage> : null}
      {searchAvailable && !loading && !error ? (!hasSearchFilter ? <StatusMessage variant="plain">{COPY.searchPrompt}: {COPY.searchPromptDetail}</StatusMessage> : searchResults.length === 0 ? <StatusMessage variant="plain">{COPY.searchEmpty}: {COPY.searchEmptyDetail}</StatusMessage> : <Text size="sm" tone="secondary">{searchResults.length} kết quả</Text>) : null}
      {!isGoalWallet && !isCreditWallet && !loading && !error ? groups.map((group) => {
        const total = group.rows.filter(isReportableTransaction).reduce((sum, transaction) => sum + signedTransactionAmount(transaction), 0);
        return <SurfaceCard key={group.key} tone="form" padding="md"><div className="mb-3 flex items-center justify-between gap-2"><div className="flex items-center gap-3">{!byCategory ? <Text size="4xl" weight="bold">{Number(group.key.slice(8))}</Text> : null}<div><Text size="sm" tone="secondary">{byCategory ? group.label : new Intl.DateTimeFormat("vi-VN", { weekday: "long", timeZone:"UTC" }).format(new Date(`${group.key}T12:00:00Z`))}</Text><Text size="xs" tone="secondary">{byCategory ? `${group.rows.length} giao dịch` : new Intl.DateTimeFormat("vi-VN", { month: "long", year: "numeric", timeZone:"UTC" }).format(new Date(`${group.key}T12:00:00Z`))}</Text></div></div><Text numeric weight="bold">{formatVND(total)}</Text></div><Divider /><div className="mt-3 space-y-2">{group.rows.map((transaction) => {
          const category = transaction.category_id ? categoryByID.get(transaction.category_id) : undefined;
          const presentation = category ? categoryPresentationFor(category.system_key ?? category.icon_key) : { icon: Tags, tone: "categorySlate" as const };
          const title = category?.name ?? (transaction.type === "income" ? "Khoản thu" : transaction.type === "adjustment" ? "Điều chỉnh số dư" : "Khoản chi");
          const immutable = transaction.transfer_id != null || transaction.type === "adjustment";
          const pending = projection.pendingIds.has(transaction.id);
          const queuedCreate = pending ? queueRows.find(candidate => candidate.ownerId === ownerID && candidate.operation === "transaction.create" && candidate.body.id === transaction.id && candidate.state !== "cancelled" && candidate.state !== "conflict" && candidate.state !== "rejected" && candidate.state !== "applied") : undefined;
          const hasWaitingChild = queueRows.some(candidate => candidate.ownerId === ownerID && candidate.targetId === transaction.id && (candidate.operation === "transaction.update" || candidate.operation === "transaction.delete") && (candidate.state === "pending" || candidate.state === "sending" || candidate.state === "retryWait" || candidate.state === "blockedAuth"));
          const reportTag = transaction.transfer_id ? "Chuyển ví" : transaction.included_in_reports === false && transaction.type !== "adjustment" ? "Không tính báo cáo" : "";
          const row = <TransactionItem item={{ title, metadata: [walletNames.get(transaction.wallet_id) ?? "Ví đã xóa", transaction.note, reportTag, pending ? "Đang chờ đồng bộ" : ""].filter(Boolean).join(" · "), amount: signedTransactionAmount(transaction), kind: transaction.transfer_id ? "transfer" : transaction.type, icon: presentation.icon, tone: presentation.tone }} onActivate={(pending && (!queuedCreate || hasWaitingChild)) || (projectedCreateIDs.has(transaction.id) && !pending) || selectionMode || selectedWallet?.type === "credit" || (snapshotAt !== null && (immutable || !!transaction.credit_kind)) ? undefined : () => { setEditingQueuedCreateRowID(queuedCreate?.rowId ?? null); setEditing(transaction); }} />;
          return selectionMode ? <div key={transaction.id} className="flex items-center gap-2"><BaseCheckbox label={`Chọn ${title}`} checked={selectedIDs.includes(transaction.id)} disabled={immutable || pending || projectedCreateIDs.has(transaction.id) || bulkDeleting} onChange={() => toggleSelected(transaction.id)}><span className="sr-only">{title}</span></BaseCheckbox><div className="min-w-0 flex-1">{row}</div></div> : <div key={transaction.id}>{row}</div>;
        })}</div></SurfaceCard>;
      }) : null}
      {menu ? <BaseModal label="Tùy chọn giao dịch" onClose={() => setMenu(false)}><div className="space-y-2">{!isGoalWallet && !isCreditWallet ? <><BaseButton className="w-full" variant="chip" onClick={() => { setMenu(false); openCustomPeriod(); }}>Khoảng thời gian</BaseButton><BaseButton className="w-full" variant="chip" onClick={() => { setByCategory(!byCategory); setMenu(false); }}>{byCategory ? "Xem theo ngày" : "Xem theo nhóm"}</BaseButton></> : null}<BaseButton className="w-full" variant="chip" onClick={() => { setLocalRefresh(v => v + 1); setMenu(false); }}>Tải lại giao dịch</BaseButton>{!isCreditWallet ? <><BaseButton className="w-full" variant="chip" disabled={snapshotAt !== null || visible.length === 0} onClick={() => { setMenu(false); setSelectionMode(true); setSelectedIDs([]); setBulkError(""); if (searchOpen) closeSearch(); }}>Xóa nhiều giao dịch</BaseButton><BaseButton className="w-full" variant="chip" onClick={() => { setMenu(false); setCreatingTransfer(true); }}>Chuyển tiền đến ví khác</BaseButton><BaseButton className="w-full" variant="chip" onClick={() => { setMenu(false); setCreatingAdjustment(true); }}>Điều chỉnh số dư</BaseButton></> : null}<BaseButton className="w-full" variant="chip" disabled>Đồng bộ ví</BaseButton><Text size="xs" tone="secondary">Giao dịch chuyển ví và điều chỉnh số dư cần thao tác riêng để bảo toàn số dư.</Text><BaseButton variant="ghost" onClick={() => setMenu(false)}>Đóng</BaseButton></div></BaseModal> : null}
      {period ? <BaseModal label="Khoảng thời gian" onClose={() => setPeriod(false)}><DateField label="Từ ngày" value={draftFrom} stepper={false} onChange={setDraftFrom} /><DateField label="Đến ngày" value={draftTo} stepper={false} onChange={setDraftTo} />{draftFrom && draftTo && draftTo < draftFrom ? <StatusMessage tone="danger">Ngày kết thúc phải sau ngày bắt đầu.</StatusMessage> : null}<div className="flex gap-2"><BaseButton variant="ghost" onClick={() => { setFrom(""); setTo(""); setWeekOffset(0); setPeriodMode("week"); setPeriod(false); }}>Tuần này</BaseButton><BaseButton disabled={!!(draftFrom && draftTo && draftTo < draftFrom)} onClick={() => { setFrom(draftFrom); setTo(draftTo); setPeriodMode(draftFrom || draftTo ? "custom" : "week"); if (!draftFrom && !draftTo) setWeekOffset(0); setPeriod(false); }}>Xong</BaseButton></div></BaseModal> : null}
      {editing ? <QuickAddSheet transaction={editing} travelLinkEligible={editingTravelLinkEligible} offlineCreateRowID={editingQueuedCreateRowID ?? undefined} onClose={() => { setEditing(null); setEditingQueuedCreateRowID(null); }} onQueueChanged={onQueueChanged} onDuplicate={editing.type !== "adjustment" && !editing.transfer_id && !editing.credit_kind ? () => { setEditing(null); setEditingQueuedCreateRowID(null); setDuplicating(editing); } : undefined} onSaved={() => { setLocalRefresh((value) => value + 1); onChanged(); }} /> : null}
      {duplicating ? <QuickAddSheet duplicateFrom={duplicating} onClose={() => setDuplicating(null)} onSaved={() => { setDuplicating(null); setLocalRefresh((value) => value + 1); onChanged(); }} /> : null}
      {creatingTransfer ? <QuickAddSheet transferOnly onClose={() => setCreatingTransfer(false)} onSaved={() => { setCreatingTransfer(false); setLocalRefresh((value) => value + 1); onChanged(); }} /> : null}
      {creatingAdjustment ? <WalletAdjustmentSheet wallets={wallets} onClose={() => setCreatingAdjustment(false)} onSaved={() => { setCreatingAdjustment(false); setLocalRefresh((value) => value + 1); onChanged(); }} /> : null}
    </section>
  );
}
