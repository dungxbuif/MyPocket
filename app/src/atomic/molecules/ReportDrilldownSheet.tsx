import { useEffect, useRef, useState } from "react";
import { Tags } from "lucide-react";
import { BaseBottomSheet } from "./BaseBottomSheet";
import { TransactionItem } from "./TransactionItem";
import { BaseButton } from "../atoms/BaseButton";
import { StatusMessage } from "../atoms/StatusMessage";
import { Text } from "../atoms/Text";
import { AnimatedAmount } from "../atoms/AnimatedAmount";
import {
  fetchMonthlyReportTransactions,
  type ReportTransactionPage,
} from "../../services/monthlyReports";
import { fetchSavingsReportTransactions } from "../../services/savingsReports";
import { signedTransactionAmount, type Transaction } from "../../services/transactions";
import { formatAccountDateTime } from "../../services/accountTime";

export type ReportDrilldownRequest =
  | {
    source: "monthly";
    title: string;
    subtitle?: string;
    month: string;
    walletID?: string;
    categoryID?: string;
    snapshotID?: string;
    targetID?: string;
    kind?: "all" | "income" | "expense";
  }
  | {
    source: "savings";
    title: string;
    subtitle?: string;
    month: string;
    walletID?: string;
    section: "goals" | "surplus";
    kind?: string;
  };

const PAGE_SIZE = 20;

export function ReportDrilldownSheet({
  ownerID,
  request,
  timezone,
  walletNames,
  masked,
  onClose,
}: {
  ownerID: string;
  request: ReportDrilldownRequest;
  timezone: string;
  walletNames: Map<string, string>;
  masked: boolean;
  onClose: () => void;
}) {
  const [items, setItems] = useState<Transaction[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const generationRef = useRef(0);

  const loadPage = async (offset: number, append: boolean, generation: number) => {
    try {
      let page: ReportTransactionPage;
      if (request.source === "monthly") {
        try {
          page = await fetchMonthlyReportTransactions({
            month: request.month,
            walletID: request.walletID,
            categoryID: request.categoryID,
            snapshotID: request.snapshotID,
            targetID: request.targetID,
            kind: request.kind ?? "expense",
            limit: PAGE_SIZE,
            offset,
          });
        } catch {
          // If the snapshot became stale, fall back cleanly to live month+category scope
          if (request.snapshotID && request.targetID) {
            page = await fetchMonthlyReportTransactions({
              month: request.month,
              walletID: request.walletID,
              categoryID: request.categoryID,
              kind: request.kind ?? "expense",
              limit: PAGE_SIZE,
              offset,
            });
          } else {
            throw new Error("failed");
          }
        }
      } else {
        page = await fetchSavingsReportTransactions({
          month: request.month,
          section: request.section,
          walletID: request.walletID,
          kind: request.kind ?? "all",
          limit: PAGE_SIZE,
          offset,
        });
      }
      if (generationRef.current !== generation) return;
      setItems((prev) => append ? [...prev, ...page.items] : page.items);
      setTotal(page.total);
      setError("");
    } catch {
      if (generationRef.current !== generation) return;
      setError("Không thể tải danh sách giao dịch chi tiết. Hãy thử lại.");
    } finally {
      if (generationRef.current === generation) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    const generation = ++generationRef.current;
    setItems([]);
    setTotal(0);
    setError("");
    setLoading(true);
    void loadPage(0, false, generation);
    return () => {
      generationRef.current += 1;
    };
  }, [ownerID, request]);

  const totalAmount = items.reduce((sum, tx) => sum + tx.amount, 0);
  const hasMore = items.length < total;

  return (
    <BaseBottomSheet title={request.title} closeLabel="Đóng chi tiết báo cáo" onClose={onClose}>
      <div className="space-y-3">
        {request.subtitle ? <Text size="xs" tone="secondary">{request.subtitle}</Text> : null}
        {!loading && !error && total > 0 ? (
          <div className="flex items-center justify-between gap-2 border-b border-line pb-2">
            <Text size="xs" tone="secondary">Hiển thị {items.length}/{total} giao dịch</Text>
            <AnimatedAmount amount={totalAmount} masked={masked} size="sm" weight="bold" tone="heading" />
          </div>
        ) : null}

        {loading ? <StatusMessage variant="plain">Đang tải giao dịch chi tiết...</StatusMessage> : null}
        {error ? (
          <div className="space-y-2">
            <StatusMessage tone="danger" variant="plain">{error}</StatusMessage>
            <BaseButton
              variant="ghost"
              size="sm"
              onClick={() => {
                const generation = ++generationRef.current;
                setLoading(true);
                setError("");
                void loadPage(0, false, generation);
              }}
            >
              Thử lại
            </BaseButton>
          </div>
        ) : null}
        {!loading && !error && items.length === 0 ? (
          <StatusMessage variant="plain">Không có giao dịch nào trong phạm vi này.</StatusMessage>
        ) : null}

        {!loading && items.length > 0 ? (
          <div className="space-y-2">
            {items.map((tx) => (
              <TransactionItem
                key={tx.id}
                item={{
                  title: tx.note?.trim() || (tx.type === "income" ? "Khoản thu" : "Khoản chi"),
                  metadata: [
                    formatAccountDateTime(tx.occurred_at, timezone),
                    walletNames.get(tx.wallet_id) ?? "Ví",
                  ].filter(Boolean).join(" · "),
                  amount: signedTransactionAmount(tx),
                  kind: tx.type,
                  icon: Tags,
                  tone: tx.type === "income" ? "success" : "categorySlate",
                }}
              />
            ))}
          </div>
        ) : null}

        {hasMore ? (
          <BaseButton
            variant="secondary"
            size="sm"
            className="w-full"
            disabled={loadingMore}
            onClick={() => {
              const generation = generationRef.current;
              setLoadingMore(true);
              void loadPage(items.length, true, generation);
            }}
          >
            {loadingMore ? "Đang tải thêm..." : `Tải thêm (${total - items.length} giao dịch)`}
          </BaseButton>
        ) : null}
      </div>
    </BaseBottomSheet>
  );
}
