import { useEffect, useMemo, useRef, useState } from "react";
import { BaseButton } from "../atoms/BaseButton";
import { BaseModal } from "../atoms/BaseModal";
import { BaseBottomSheet } from "../molecules/BaseBottomSheet";
import { BaseSelect, BaseTextInput, FormField } from "../atoms/FormField";
import { AmountField } from "../molecules/AmountField";
import { Divider } from "../atoms/Divider";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { formatVND } from "../utils/format";
import {
  createCreditEntry,
  createCreditPayment,
  deleteCreditEntry,
  fetchCreditStatement,
  isAmbiguousCreditError,
  nextCreditCreateIntent,
  type CreditCreateDraft,
  type CreditCreateIntent,
  type CreditKind,
  type CreditStatement,
} from "../../services/credit";
import type { Category } from "../../services/categories";
import type { Transaction } from "../../services/transactions";
import type { Wallet } from "../../services/wallets";
import { categoryAppliesToTransaction } from "../../services/transactionLogic";

const entryKinds: Array<{ value: CreditKind; label: string }> = [
  { value: "purchase", label: "Mua hàng" },
  { value: "refund", label: "Hoàn tiền" },
  { value: "fee", label: "Phí" },
  { value: "interest", label: "Lãi" },
];

const COPY = {
  loadError: "Không thể tải sổ tín dụng.",
  saveError: "Không thể lưu thao tác tín dụng.",
  ambiguous: "Chưa nhận được phản hồi nên chưa biết đã ghi hay chưa. Hãy thử lại; hệ thống sẽ không ghi trùng.",
  deleteError: "Không xóa được bút toán. Cần kết nối mạng.",
  deleted: "Đã xóa bút toán.",
  deleteTitle: "Xóa bút toán tín dụng?",
  deleteDetail: "Dư nợ thẻ thay đổi ngay. Khoản thanh toán thẻ sẽ bị xóa cùng cả khoản trừ ở ví nguồn. Để sửa, hãy xóa rồi ghi lại.",
} as const;

function creditKindLabel(kind: Transaction["credit_kind"]): string {
  if (kind === "purchase") return "Mua hàng";
  if (kind === "refund") return "Hoàn tiền";
  if (kind === "fee") return "Phí";
  if (kind === "payment") return "Thanh toán";
  return "Lãi";
}

export type CreditAction = "entry" | "payment";
export type CreditIntentState = Record<CreditAction, CreditCreateIntent | null>;
export const EMPTY_CREDIT_INTENTS: CreditIntentState = { entry: null, payment: null };

/** Keeps a pending intent for the same action even while its sheet is closed. */
export function rememberCreditIntent(state: CreditIntentState, action: CreditAction, draft: CreditCreateDraft): { state: CreditIntentState; intent: CreditCreateIntent } {
  const intent = nextCreditCreateIntent(state[action], draft);
  if (intent === state[action]) return { state, intent };
  return { state: { ...state, [action]: intent }, intent };
}

/** Clears only the confirmed action; the other pending intent stays retryable. */
export function clearCreditIntent(state: CreditIntentState, action: CreditAction): CreditIntentState {
  if (!state[action]) return state;
  return { ...state, [action]: null };
}

export function CreditWalletPanel({ wallet, wallets, categories, onChanged }: { wallet: Wallet; wallets: Wallet[]; categories: Category[]; onChanged: () => void }) {
  const [statement, setStatement] = useState<CreditStatement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [action, setAction] = useState<"entry" | "payment" | null>(null);
  const [saving, setSaving] = useState(false);
  const [kind, setKind] = useState<CreditKind>("purchase");
  const [amount, setAmount] = useState("");
  const [sourceWalletID, setSourceWalletID] = useState("");
  const [note, setNote] = useState("");
  const [categoryID, setCategoryID] = useState("");
  const [intents, setIntents] = useState<CreditIntentState>(EMPTY_CREDIT_INTENTS);
  const [deleteTarget, setDeleteTarget] = useState<Transaction | null>(null);
  const [deleting, setDeleting] = useState(false);
  const requestRef = useRef(0);
  const liveRef = useRef(true);
  const sourceWallets = useMemo(() => wallets.filter(item => item.type !== "credit" && item.id !== wallet.id), [wallets, wallet.id]);
  const categoriesForKind = useMemo(() => {
    const type = kind === "refund" ? "income" : "expense";
    return categories.filter(category => categoryAppliesToTransaction(category, type, wallet.id, wallet.type));
  }, [categories, kind, wallet.id, wallet.type]);

  const load = () => {
    const request = ++requestRef.current;
    setLoading(true);
    setError("");
    fetchCreditStatement(wallet.id)
      .then(next => { if (request === requestRef.current) setStatement(next); })
      .catch(() => { if (request === requestRef.current) setError(COPY.loadError); })
      .finally(() => { if (request === requestRef.current) setLoading(false); });
  };

  useEffect(() => {
    liveRef.current = true;
    setStatement(null);
    setAction(null);
    setIntents(EMPTY_CREDIT_INTENTS);
    setAmount("");
    setNote("");
    setError("");
    setNotice("");
    load();
    return () => { requestRef.current += 1; liveRef.current = false; };
  }, [wallet.id]);

  useEffect(() => { if (!sourceWalletID && sourceWallets[0]) setSourceWalletID(sourceWallets[0].id); }, [sourceWalletID, sourceWallets]);
  useEffect(() => { if (!categoryID || !categoriesForKind.some(category => category.id === categoryID)) setCategoryID(categoriesForKind[0]?.id ?? ""); }, [categoryID, categoriesForKind]);

  const beginAction = (next: CreditAction) => {
    setAction(next);
    setError("");
    setNotice("");
    if (next === "entry") {
      const pending = intents.entry;
      if (pending && pending.draft.action === "entry") {
        setKind(pending.draft.input.kind);
        setCategoryID(pending.draft.input.category_id ?? "");
        setAmount(String(pending.draft.input.amount));
        setNote(pending.draft.input.note ?? "");
      } else {
        setAmount("");
        setNote("");
        setCategoryID(categoriesForKind[0]?.id ?? "");
      }
      return;
    }
    const pending = intents.payment;
    if (pending && pending.draft.action === "payment") {
      const pendingSource = pending.draft.input.source_wallet_id;
      setSourceWalletID(sourceWallets.some(item => item.id === pendingSource) ? pendingSource : sourceWallets[0]?.id ?? "");
      setAmount(String(pending.draft.input.amount));
      setNote(pending.draft.input.note ?? "");
    } else {
      setAmount("");
      setNote("");
    }
  };
  const close = () => {
    if (saving) return;
    setAction(null);
    setAmount("");
    setNote("");
    setError("");
  };

  const save = async () => {
    const value = Number(amount);
    if (!action || !Number.isFinite(value) || value <= 0) return;
    const submittingAction = action;
    const draft: CreditCreateDraft = submittingAction === "entry"
      ? { action: "entry", input: { kind, category_id: categoryID, amount: value, note: note.trim() || undefined } }
      : { action: "payment", input: { source_wallet_id: sourceWalletID, amount: value, note: note.trim() || undefined } };
    const remembered = rememberCreditIntent(intents, submittingAction, draft);
    const nextIntent = remembered.intent;
    if (remembered.state !== intents) setIntents(remembered.state);
    try {
      setSaving(true);
      setError("");
      setNotice("");
      if (nextIntent.draft.action === "entry") {
        await createCreditEntry(wallet.id, { ...nextIntent.draft.input, occurred_at: nextIntent.occurred_at }, nextIntent.key);
      } else {
        await createCreditPayment(wallet.id, { ...nextIntent.draft.input, occurred_at: nextIntent.occurred_at }, nextIntent.key);
      }
      if (!liveRef.current) return;
      setAction(null);
      setIntents(current => clearCreditIntent(current, submittingAction));
      setAmount("");
      setNote("");
      load();
      onChanged();
    } catch (caught) {
      if (!liveRef.current) return;
      setError(isAmbiguousCreditError(caught) ? COPY.ambiguous : COPY.saveError);
    } finally {
      if (liveRef.current) setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    const target = deleteTarget;
    try {
      setDeleting(true);
      setError("");
      setNotice("");
      await deleteCreditEntry(wallet.id, target.id);
      if (!liveRef.current) return;
      setDeleteTarget(null);
      setNotice(COPY.deleted);
      load();
      onChanged();
    } catch {
      if (!liveRef.current) return;
      setDeleteTarget(null);
      setError(COPY.deleteError);
    } finally {
      if (liveRef.current) setDeleting(false);
    }
  };

  const balanceLabel = statement ? formatVND(Math.abs(statement.balance)) : "—";
  return <div className="space-y-3">
    {loading && !statement ? <StatusMessage>Đang tải sổ tín dụng...</StatusMessage> : null}
    {error && !action ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
    {notice ? <StatusMessage>{notice}</StatusMessage> : null}
    {statement ? <SurfaceCard tone="form" padding="md"><div className="grid grid-cols-2 gap-3"><div><Text size="xs" tone="secondary">Dư nợ hiện tại</Text><Text size="xl" weight="bold" numeric>{balanceLabel}</Text></div><div><Text size="xs" tone="secondary">Còn khả dụng</Text><Text size="xl" weight="bold" numeric tone={statement.available_credit < 0 ? "danger" : "action"}>{formatVND(statement.available_credit)}</Text></div></div><Divider /><div className="flex justify-between"><Text size="sm" tone="secondary">Hạn mức</Text><Text size="sm" numeric>{formatVND(statement.credit_limit)}</Text></div>{statement.payment_status !== "not_configured" ? <><div className="mt-2 flex justify-between"><Text size="sm" tone="secondary">Kỳ này cần trả</Text><Text size="sm" numeric tone={statement.payment_status === "overdue" ? "danger" : "ink"}>{formatVND(statement.amount_due)}</Text></div><Text size="xs" tone={statement.payment_status === "overdue" ? "danger" : "secondary"}>{statement.payment_status === "paid" ? "Đã thanh toán" : statement.payment_status === "partial" ? "Đã trả một phần" : statement.payment_status === "overdue" ? "Đã quá hạn" : "Đang đến hạn"}{statement.payment_due_at ? ` · hạn ${new Date(statement.payment_due_at).toLocaleDateString("vi-VN")}` : ""}</Text></> : <Text size="xs" tone="secondary" className="mt-2">Chưa cấu hình dư nợ sao kê và ngày đến hạn.</Text>}</SurfaceCard> : null}
    <div className="grid grid-cols-2 gap-2"><BaseButton onClick={() => beginAction("entry")}>Thêm giao dịch</BaseButton><BaseButton variant="chip" onClick={() => beginAction("payment")}>Thanh toán thẻ</BaseButton></div>
    {statement && statement.items.length === 0 ? <StatusMessage variant="plain">Chưa có giao dịch tín dụng.</StatusMessage> : null}
    {statement?.items.map(item => <SurfaceCard key={item.id} tone="form" padding="sm"><div className="flex items-center justify-between gap-3"><div className="min-w-0"><Text size="sm">{creditKindLabel(item.credit_kind)}</Text><Text size="xs" tone="secondary">{item.note || new Date(item.occurred_at).toLocaleDateString("vi-VN")}</Text></div><div className="flex shrink-0 items-center gap-2"><Text numeric tone={item.type === "income" ? "action" : "danger"}>{item.type === "income" ? "+" : "−"}{formatVND(item.amount)}</Text><BaseButton variant="ghost" size="sm" aria-label={`Xóa bút toán ${creditKindLabel(item.credit_kind)}`} disabled={saving || deleting} onClick={() => setDeleteTarget(item)}>Xóa</BaseButton></div></div></SurfaceCard>)}
    {action ? <BaseBottomSheet presentation="form" title={action === "payment" ? "Thanh toán thẻ" : "Thêm giao dịch tín dụng"} closeLabel="Hủy" onClose={close} closingDisabled={saving} footer={<BaseButton className="w-full" size="lg" loading={saving} disabled={!amount || (action === "entry" && !categoryID) || (action === "payment" && !sourceWalletID)} onClick={() => void save()}>Lưu</BaseButton>}><div className="space-y-3">{error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}<SurfaceCard tone="form" padding="md">{action === "entry" ? <><FormField label="Loại giao dịch"><BaseSelect value={kind} disabled={saving} onChange={event => setKind(event.target.value as CreditKind)}>{entryKinds.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</BaseSelect></FormField><Divider /><FormField label="Nhóm"><BaseSelect required value={categoryID} disabled={saving} onChange={event => setCategoryID(event.target.value)}>{categoriesForKind.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</BaseSelect></FormField></> : <FormField label="Ví thanh toán"><BaseSelect value={sourceWalletID} disabled={saving} onChange={event => setSourceWalletID(event.target.value)}>{sourceWallets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</BaseSelect></FormField>}<AmountField value={amount} disabled={saving} onChange={setAmount} /><FormField label="Ghi chú"><BaseTextInput variant="inline" value={note} disabled={saving} onChange={event => setNote(event.target.value)} /></FormField></SurfaceCard></div></BaseBottomSheet> : null}
    {deleteTarget ? <BaseModal label={COPY.deleteTitle} onClose={() => { if (!deleting) setDeleteTarget(null); }}><div className="space-y-3"><Text weight="bold">{COPY.deleteTitle}</Text><Text size="sm" tone="secondary">{COPY.deleteDetail}</Text><div className="flex gap-2"><BaseButton variant="ghost" className="flex-1" disabled={deleting} onClick={() => setDeleteTarget(null)}>Hủy</BaseButton><BaseButton variant="danger" className="flex-1" loading={deleting} onClick={() => void confirmDelete()}>Xóa</BaseButton></div></div></BaseModal> : null}
  </div>;
}
