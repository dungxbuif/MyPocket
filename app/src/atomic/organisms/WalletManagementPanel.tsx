import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { WalletSelectionList } from "../molecules/WalletSelectionList";
import { ArrowLeft, CreditCard, Landmark, PiggyBank, Plus, Trash2, WalletCards } from "lucide-react";

import { BaseButton } from "../atoms/BaseButton";
import { BaseLink } from "../atoms/BaseLink";
import { IconBadge } from "../atoms/IconBadge";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { EMPTY_WALLET_FORM, type WalletFormState, WalletEditorForm, walletFormToInput } from "../molecules/WalletEditorForm";
import { formatVND } from "../utils/format";
import { BaseBottomSheet } from "../molecules/BaseBottomSheet";
import { WalletCreateForm, WalletTypePicker, canCreateWallet } from "../molecules/WalletCreateForm";
import { fetchTransactions, type Transaction } from "../../services/transactions";
import { fetchCategories, type Category } from "../../services/categories";
import { createWallet, deleteWallet, fetchWallets, updateWallet, WALLET_TYPES, type Wallet } from "../../services/wallets";
import { transactionsSearch } from "../../services/walletNavigation";

const COPY = { title: "Ví của tôi", subtitle: "Tạo, sửa hoặc xóa ví", add: "Thêm ví", loading: "Đang tải ví...", empty: "Chưa có ví nào.", error: "Không thể lưu thay đổi. Vui lòng thử lại.", edit: "Sửa", delete: "Xóa" } as const;
const WALLET_ICONS = { [WALLET_TYPES.basic]: WalletCards, [WALLET_TYPES.goal]: PiggyBank, [WALLET_TYPES.credit]: CreditCard } as const;

function toForm(wallet: Wallet): WalletFormState {
  return { name: wallet.name, type: wallet.type, openingBalance: String(wallet.opening_balance), isInTotal: wallet.is_in_total, description: wallet.description ?? "", targetAmount: wallet.target_amount ? String(wallet.target_amount) : "", targetDate: wallet.target_date?.slice(0,10) ?? "", creditLimit: wallet.credit_limit ? String(wallet.credit_limit) : "", lastStatementBalance: wallet.last_statement_balance != null ? String(wallet.last_statement_balance) : "", statementDay: wallet.statement_day != null ? String(wallet.statement_day) : "", paymentDueDay: wallet.payment_due_day != null ? String(wallet.payment_due_day) : "", goalNotificationsEnabled: wallet.goal_notifications_enabled ?? false };
}

function deleteWarning(transactionCount: number): string {
  const impact = transactionCount > 0 ? ` ${transactionCount} giao dịch thuộc ví cũng sẽ bị xóa và báo cáo sẽ được tính lại.` : " Ví chưa có giao dịch.";
  return `Xóa vĩnh viễn ví này?${impact} Thao tác không thể hoàn tác.`;
}

export function WalletManagementPanel({ ownerID = "", onChanged, refreshKey = 0 }: { ownerID?: string; onChanged: () => void; refreshKey?: number }) {
  const navigate = useNavigate();
  const [editingList, setEditingList] = useState(false);
  const [selectedID, setSelectedID] = useState<string | null>(null);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [form, setForm] = useState<WalletFormState | null>(null);
  const [editingID, setEditingID] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [choosingType, setChoosingType] = useState(false);
  const [dataOwnerKey, setDataOwnerKey] = useState("");
  const requestRef = useRef(0);
  const ownerRef = useRef(ownerID);

  // Never paint a previous owner's wallets, even for the transition render
  // before the owner-change effect clears local state.
  const currentData = dataOwnerKey === ownerID;

  const load = async (request: number, targetOwner: string) => {
    const isCurrent = () => request === requestRef.current;
    try {
      setLoading(true);
      const [nextWallets, nextTransactions, nextCategories] = await Promise.all([fetchWallets(), fetchTransactions(), fetchCategories()]);
      if (!isCurrent()) return;
      setWallets(nextWallets);
      setTransactions(nextTransactions);
      setCategories(nextCategories);
      setError("");
    } catch {
      if (isCurrent()) setError(COPY.error);
    } finally {
      if (isCurrent()) {
        setDataOwnerKey(targetOwner);
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    const request = ++requestRef.current;
    const ownerChanged = ownerRef.current !== ownerID;
    ownerRef.current = ownerID;
    if (ownerChanged) {
      setWallets([]);
      setTransactions([]);
      setCategories([]);
      setSelectedID(null);
      setForm(null);
      setEditingID(null);
      setChoosingType(false);
      setSaving(false);
      setError("");
    }
    void load(request, ownerID);
    return () => { requestRef.current += 1; };
  }, [ownerID, refreshKey]);

  const save = async () => {
    if (!form || saving || !currentData || (!editingID && !canCreateWallet(form))) return;
    const request = requestRef.current;
    const isCurrent = () => request === requestRef.current;
    try {
      setSaving(true);
      setError("");
      const input = walletFormToInput(form);
      if (editingID) await updateWallet(editingID, input);
      else await createWallet(input);
      // A write that finishes after the owner changed must not reload the new
      // owner or advance the shared refresh callback.
      if (!isCurrent()) return;
      setForm(null);
      setEditingID(null);
      await load(request, ownerID);
      if (!isCurrent()) return;
      onChanged();
    } catch {
      if (isCurrent()) setError(COPY.error);
    } finally {
      if (isCurrent()) setSaving(false);
    }
  };

  const remove = async (id: string) => {
    const count = transactions.filter((transaction) => transaction.wallet_id === id).length;
    if (!window.confirm(deleteWarning(count))) return false;
    const request = requestRef.current;
    const isCurrent = () => request === requestRef.current;
    try {
      await deleteWallet(id);
      if (!isCurrent()) return false;
      await load(request, ownerID);
      if (!isCurrent()) return false;
      onChanged();
      setForm(null);
      setEditingID(null);
      setSelectedID(current => current === id ? null : current);
      return true;
    } catch {
      if (isCurrent()) setError(COPY.error);
      return false;
    }
  };

  return (
    <section className="space-y-3">
      <header className="mb-6 grid grid-cols-[1fr_auto_1fr] items-center"><BaseButton variant="chip" size="sm" className="justify-self-start" onClick={() => void navigate({ to: "/account" })}>Đóng</BaseButton><Text as="h1" size="lg" weight="bold">Chọn Ví</Text><BaseButton variant="chip" size="sm" className="justify-self-end" onClick={() => setEditingList(value => !value)}>{editingList ? "Xong" : "Sửa"}</BaseButton></header>
      {error && currentData && (!form || editingID) ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      {currentData && form && editingID ? <BaseBottomSheet title="Sửa ví" closeLabel="Đóng" onClose={() => { if (!saving) { setForm(null); setEditingID(null); } }}><div className="space-y-3">{error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}<WalletEditorForm state={form} onChange={setForm} onSubmit={() => void save()} onCancel={() => { if (!saving) { setForm(null); setEditingID(null); } }} saving={saving} editing /><BaseButton variant="danger" disabled={saving} onClick={() => void remove(editingID)}><Trash2 size={16} />Xóa ví</BaseButton></div></BaseBottomSheet> : null}
      {currentData && form && !editingID ? <BaseBottomSheet title={choosingType ? "Chọn loại ví" : "Thêm Ví"} closeLabel={choosingType ? "Quay lại" : "Hủy"} presentation="form" closingDisabled={saving} onClose={() => { if (saving) return; if (choosingType) setChoosingType(false); else { setForm(null); setError(""); } }} headerAction={!choosingType ? <BaseButton type="submit" form="wallet-create-form" size="sm" loading={saving} loadingLabel="Đang lưu" disabled={!canCreateWallet(form)}>Lưu</BaseButton> : undefined}>
        {choosingType ? <WalletTypePicker value={form.type} onSelect={(type) => { setForm({ ...form, type }); setChoosingType(false); }} /> : <div className="space-y-3">{error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}<WalletCreateForm state={form} onChange={setForm} saving={saving} onSelectType={() => setChoosingType(true)} onSubmit={() => void save()} /></div>}
      </BaseBottomSheet> : null}
      {!currentData || loading ? <StatusMessage>{COPY.loading}</StatusMessage> : null}
      {currentData && !loading ? <WalletSelectionList wallets={wallets} selectedID={selectedID} editing={editingList} onDetail={(id) => { void navigate({ to: "/account/wallets/$walletId", params: { walletId: id } }); }} onAdd={() => { setEditingID(null); setError(""); setForm(EMPTY_WALLET_FORM); }} onSelect={(id) => { if (editingList && id) { const wallet = wallets.find(item => item.id === id); if (wallet) { setError(""); setEditingID(id); setForm(toForm(wallet)); } } else { setSelectedID(id); void navigate({ to: "/transactions", search: transactionsSearch(id) }); } }} /> : null}
    </section>
  );
}
