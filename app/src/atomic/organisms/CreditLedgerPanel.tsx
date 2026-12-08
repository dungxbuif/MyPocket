import { useEffect, useMemo, useRef, useState } from "react";
import { BaseButton } from "../atoms/BaseButton";
import { BaseSelect, FormField } from "../atoms/FormField";
import { ScreenHeader } from "../molecules/ScreenHeader";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { fetchCategories, type Category } from "../../services/categories";
import { fetchWallets, type Wallet } from "../../services/wallets";
import { CreditWalletPanel } from "./CreditWalletPanel";

const COPY = {
  title: "Sổ tín dụng",
  subtitle: "Sao kê, bút toán và thanh toán thẻ tín dụng.",
  loading: "Đang tải sổ tín dụng...",
  walletError: "Không thể tải ví tín dụng.",
  categoryError: "Không thể tải nhóm giao dịch. Chưa thể thêm bút toán tín dụng.",
  empty: "Chưa có ví tín dụng. Tạo ví loại tín dụng trong mục Ví.",
  retry: "Thử lại",
  selectorLabel: "Ví tín dụng",
} as const;

export function creditWalletsFrom(wallets: Wallet[]): Wallet[] {
  return wallets.filter(wallet => wallet.type === "credit");
}

export function resolveSelectedCreditWalletID(wallets: Wallet[], currentID: string, preferredID?: string): string {
  if (currentID && wallets.some(wallet => wallet.id === currentID)) return currentID;
  if (preferredID && wallets.some(wallet => wallet.id === preferredID)) return preferredID;
  return wallets[0]?.id ?? "";
}

export function CreditLedgerPanel({ ownerID = "", refreshKey = 0, preferredWalletID, onChanged }: {
  ownerID?: string;
  refreshKey?: number;
  preferredWalletID?: string;
  onChanged?: () => void;
}) {
  const [allWallets, setAllWallets] = useState<Wallet[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [selectedWalletID, setSelectedWalletID] = useState("");
  const [dataOwnerKey, setDataOwnerKey] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [categoryError, setCategoryError] = useState("");
  const [reload, setReload] = useState(0);
  const requestRef = useRef(0);
  const ownerRef = useRef(ownerID);
  const preferredRef = useRef(preferredWalletID);
  preferredRef.current = preferredWalletID;

  useEffect(() => {
    const request = ++requestRef.current;
    const isCurrent = () => request === requestRef.current;
    const ownerChanged = ownerRef.current !== ownerID;
    ownerRef.current = ownerID;
    if (ownerChanged) {
      setAllWallets([]);
      setCategories([]);
      setSelectedWalletID("");
    }
    setLoading(true);
    setError("");
    setCategoryError("");
    Promise.allSettled([fetchWallets(), fetchCategories()]).then(([walletResult, categoryResult]) => {
      if (!isCurrent()) return;
      if (walletResult.status === "fulfilled") {
        setAllWallets(walletResult.value);
        const nextCreditWallets = creditWalletsFrom(walletResult.value);
        setSelectedWalletID(currentID => resolveSelectedCreditWalletID(nextCreditWallets, currentID, preferredRef.current));
      } else {
        setError(COPY.walletError);
      }
      if (categoryResult.status === "fulfilled") {
        setCategories(categoryResult.value);
      } else {
        setCategories([]);
        setCategoryError(COPY.categoryError);
      }
    }).finally(() => {
      if (!isCurrent()) return;
      setDataOwnerKey(ownerID);
      setLoading(false);
    });
    return () => { requestRef.current += 1; };
  }, [ownerID, refreshKey, reload]);

  const creditWallets = useMemo(() => creditWalletsFrom(allWallets), [allWallets]);
  const currentData = dataOwnerKey === ownerID;
  const visibleCreditWallets = currentData ? creditWallets : [];
  const selectedWallet = currentData ? creditWallets.find(wallet => wallet.id === selectedWalletID) : undefined;
  const visibleError = currentData ? error : "";
  const visibleCategoryError = currentData ? categoryError : "";
  const retry = () => setReload(value => value + 1);
  const changed = () => { setReload(value => value + 1); onChanged?.(); };

  return <section className="space-y-3">
    <ScreenHeader title={COPY.title} subtitle={COPY.subtitle} />
    {(!currentData || (loading && visibleCreditWallets.length === 0)) ? <StatusMessage>{COPY.loading}</StatusMessage> : null}
    {visibleError ? <StatusMessage tone="danger">{visibleError}<BaseButton variant="ghost" onClick={retry}>{COPY.retry}</BaseButton></StatusMessage> : null}
    {currentData && !loading && !visibleError && creditWallets.length === 0 ? <StatusMessage variant="plain">{COPY.empty}</StatusMessage> : null}
    {visibleCreditWallets.length > 0 ? <>
      <SurfaceCard tone="form" padding="md">
        <FormField label={COPY.selectorLabel}>
          <BaseSelect value={selectedWalletID} disabled={loading} onChange={event => setSelectedWalletID(event.target.value)}>
            {visibleCreditWallets.map(wallet => <option key={wallet.id} value={wallet.id}>{wallet.name}</option>)}
          </BaseSelect>
        </FormField>
        <Text size="xs" tone="secondary" className="mt-1">Chọn ví để xem sao kê, ghi bút toán hoặc thanh toán thẻ.</Text>
      </SurfaceCard>
      {visibleCategoryError ? <StatusMessage tone="danger">{visibleCategoryError}</StatusMessage> : null}
      {selectedWallet ? <CreditWalletPanel
        key={`${ownerID}:${refreshKey}:${selectedWallet.id}`}
        wallet={selectedWallet}
        wallets={allWallets}
        categories={categories}
        onChanged={changed}
      /> : null}
    </> : null}
  </section>;
}
