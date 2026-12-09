import { useEffect, useRef, useState } from "react";
import { BaseButton } from "../atoms/BaseButton";
import { StatusMessage } from "../atoms/StatusMessage";
import { Text } from "../atoms/Text";
import { ApiError } from "../../services/api";
import { fetchCategories, type Category } from "../../services/categories";
import { fetchTransactions, type Transaction } from "../../services/transactions";
import { fetchWallets, type Wallet } from "../../services/wallets";
import { CreditWalletPanel } from "./CreditWalletPanel";
import { WalletDetailPanel } from "./SavingsWalletPanel";

const COPY = {
  title: "Chi tiết ví",
  back: "Chọn ví",
  loading: "Đang tải ví...",
  loadError: "Không thể tải ví. Vui lòng thử lại.",
  unauthorized: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
  unavailable: "Ví này không khả dụng cho tài khoản hiện tại.",
  unavailableDetail: "Ví có thể đã bị xóa hoặc thuộc tài khoản khác.",
  retry: "Thử lại",
} as const;

type LoadError = "" | "unauthorized" | "load";

/** Parses the typed `/account/wallets/$walletId` route; the list route is not a detail. */
export function walletDetailIDFromPath(pathname: string): string {
  const match = pathname.match(/^\/account\/wallets\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : "";
}

/**
 * Owner-scoped wallet detail route. It reuses the existing basic/goal
 * `WalletDetailPanel` and the credit panel/statement contract; it never writes
 * a financial row itself. The target is resolved from the authenticated
 * owner's wallet list, so a missing or foreign id fails closed. Content is
 * bound to one `ownerID:walletId` key: the first render after a switch paints a
 * loading frame, not the previous owner's wallet, and late reads/writes from
 * the abandoned scope cannot repaint or refresh the new one.
 */
export function WalletDetailRoutePanel({ ownerID, walletId, refreshKey = 0, onBack, onChanged, onQueueChanged }: {
  ownerID: string;
  walletId: string;
  refreshKey?: number;
  onBack: () => void;
  onChanged: () => void;
  onQueueChanged?: () => void;
}) {
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<LoadError>("");
  const [dataKey, setDataKey] = useState("");
  const [reload, setReload] = useState(0);
  const requestRef = useRef(0);
  const ownerRef = useRef(ownerID);
  const key = `${ownerID}:${walletId}`;
  // Latest committed scope. Assigned during render so a callback captured by
  // the abandoned owner render can never pass the guard after the switch.
  const activeKeyRef = useRef(key);
  activeKeyRef.current = key;

  useEffect(() => {
    const request = ++requestRef.current;
    const isCurrent = () => request === requestRef.current && ownerRef.current === ownerID;
    const ownerChanged = ownerRef.current !== ownerID;
    ownerRef.current = ownerID;
    if (ownerChanged) {
      setWallets([]);
      setTransactions([]);
      setCategories([]);
      setError("");
    }
    setLoading(true);
    setError("");
    Promise.all([fetchWallets(), fetchTransactions(), fetchCategories()])
      .then(([nextWallets, nextTransactions, nextCategories]) => {
        if (!isCurrent()) return;
        setWallets(nextWallets);
        setTransactions(nextTransactions);
        setCategories(nextCategories);
      })
      .catch((caught) => {
        if (!isCurrent()) return;
        setError(caught instanceof ApiError && caught.status === 401 ? "unauthorized" : "load");
      })
      .finally(() => {
        if (!isCurrent()) return;
        setDataKey(key);
        setLoading(false);
      });
    return () => { requestRef.current += 1; };
  }, [ownerID, key, refreshKey, reload]);

  const currentData = dataKey === key;
  const wallet = currentData ? wallets.find(item => item.id === walletId) : undefined;
  const changed = () => {
    if (activeKeyRef.current !== key) return;
    setReload(value => value + 1);
    onChanged();
  };

  return <section className="space-y-3">
    <header className="flex items-center justify-between gap-3">
      <BaseButton variant="chip" onClick={onBack}>{COPY.back}</BaseButton>
      <Text as="h1" size="lg" weight="bold" className="truncate">{wallet ? wallet.name : COPY.title}</Text>
    </header>
    {!currentData || (loading && !wallet) ? <StatusMessage>{COPY.loading}</StatusMessage> : null}
    {currentData && error ? <StatusMessage tone="danger">{error === "unauthorized" ? COPY.unauthorized : COPY.loadError}{error === "load" ? <BaseButton variant="ghost" onClick={() => setReload(value => value + 1)}>{COPY.retry}</BaseButton> : null}</StatusMessage> : null}
    {currentData && !error && !loading && !wallet ? <StatusMessage>{COPY.unavailable} {COPY.unavailableDetail}</StatusMessage> : null}
    {currentData && !error && wallet ? wallet.type === "credit"
      ? <CreditWalletPanel key={`${ownerID}:${wallet.id}`} wallet={wallet} wallets={wallets} categories={categories} onChanged={changed} />
      : <WalletDetailPanel embedded wallet={wallet} transactions={transactions} categories={categories} onBack={onBack} onChanged={changed} onQueueChanged={onQueueChanged} /> : null}
  </section>;
}
