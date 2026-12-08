import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { AmountField } from "../molecules/AmountField";
import { BaseBottomSheet } from "../molecules/BaseBottomSheet";
import { DateField } from "../molecules/DateField";
import { ScreenHeader } from "../molecules/ScreenHeader";
import { BaseModal } from "../atoms/BaseModal";
import { BaseButton } from "../atoms/BaseButton";
import { Divider } from "../atoms/Divider";
import { FormField, BaseSelect, BaseTextArea, BaseTextInput } from "../atoms/FormField";
import { IconBadge } from "../atoms/IconBadge";
import { SegmentedControl } from "../atoms/SegmentedControl";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { formatAccountDateTime, instantFromLocalDateTime, localDateTimeAt, todayDateKey } from "../../services/accountTime";
import { categoryAppliesToTransaction } from "../../services/transactionLogic";
import { fetchCategories, type Category } from "../../services/categories";
import { fetchTransactions, type Transaction } from "../../services/transactions";
import { fetchWallets, type Wallet } from "../../services/wallets";
import {
  archiveObligation,
  createObligation,
  expectedRepaymentType,
  fetchObligations,
  isObligationConflictError,
  linkedRepaymentTransactions,
  linkObligationRepayment,
  nextObligationCreateIntent,
  parseObligationDraft,
  recordObligationRepayment,
  repaymentCandidates,
  unlinkObligationRepayment,
  updateObligation,
  clearObligationPayIntentSlot,
  upsertObligationPayIntent,
  type Obligation,
  type ObligationCreateIntent,
  type ObligationDirection,
  type ObligationPayIntent,
  type ObligationRepaymentDraft,
} from "../../services/obligations";
import { formatVND } from "../utils/format";

/**
 * Web port of the native `Sổ nợ` screen. Page contract:
 * docs/design/pages/obligations/README.md. This organism owns fetching, state
 * and composition; every visual is a shared atomic base. Linking an existing
 * transaction never writes a wallet row, and the `Ghi trả nợ` /
 * `Ghi khoản được trả` flow preserves a created-but-unlinked transaction so a
 * retry can only re-link it.
 */

export type ObligationDraft = {
  direction: ObligationDirection;
  principal: string;
  counterparty: string;
  dueOn: string;
  note: string;
};

export function initialCreateDraft(timezone: string): ObligationDraft {
  return { direction: "borrowed", principal: "", counterparty: "", dueOn: todayDateKey(timezone), note: "" };
}

export function initialEditDraft(obligation: Obligation): ObligationDraft {
  return {
    direction: obligation.direction === "lent" ? "lent" : "borrowed",
    principal: String(obligation.principal_amount),
    counterparty: obligation.counterparty,
    dueOn: obligation.due_on,
    note: obligation.note ?? "",
  };
}

export type PayObligationDraft = { amount: string; walletID: string; categoryID: string; occurredAt: string; note: string };

/**
 * Payment retry identity: the retained key plus the exact UI draft that was
 * submitted with it. A timeout can leave the submit committed server-side, so
 * the intent survives sheet close/reopen until success or a changed draft.
 * Each obligation owns its own slot, so paying another obligation never
 * overwrites a pending one's key or frozen payload.
 */
export type PayIntentState = ObligationPayIntent & { ui: PayObligationDraft };

/**
 * Create retry identity: same retention contract as PayIntentState, kept for
 * the (not obligation-scoped) create editor. Cleared only on confirmed
 * success or owner switch; an edited resubmit mints a fresh key.
 */
export type CreateIntentState = ObligationCreateIntent & { ui: ObligationDraft };

/** Ordinary ledger wallets only: credit wallets settle through their own flow. */
export function payWalletOptions(wallets: Wallet[]): Wallet[] {
  return wallets.filter(wallet => wallet.type !== "credit");
}

/** Active categories that accept this repayment direction in the chosen wallet. */
export function payCategoryOptions(categories: Category[], expected: "expense" | "income", walletID: string, walletType?: Wallet["type"]): Category[] {
  return categories.filter(category => category.kind === expected && category.is_active !== false && categoryAppliesToTransaction(category, expected, walletID, walletType));
}

export function repaymentOptionLabel(transaction: Transaction, timezone: string): string {
  const note = transaction.note?.trim();
  return `${formatVND(transaction.amount)} · ${formatAccountDateTime(transaction.occurred_at, timezone)}${note ? ` · ${note}` : ""}`;
}

export function ObligationsEmptyState({ archived }: { archived: boolean }) {
  return archived ? (
    <StatusMessage variant="plain">Chưa có khoản đã lưu trữ. Khoản đã lưu trữ và lịch sử trả gốc sẽ hiện ở đây.</StatusMessage>
  ) : (
    <StatusMessage variant="plain">Chưa có khoản vay/nợ. Thêm khoản vay/nợ để bắt đầu theo dõi.</StatusMessage>
  );
}

export function ObligationsErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="space-y-3">
      <StatusMessage tone="danger">{message || "Không tải được sổ nợ."}</StatusMessage>
      <BaseButton variant="ghost" onClick={onRetry}>Thử lại</BaseButton>
    </div>
  );
}

function obligationDirectionLabel(obligation: Obligation): string {
  return obligation.direction === "borrowed" ? "Tôi vay" : "Tôi cho vay";
}

export function ObligationRowCard({
  obligation,
  linkedTransactions,
  archived = false,
  timezone,
  onEdit,
  onArchive,
  onBeginLink,
  onBeginPay,
  onUnlink,
}: {
  obligation: Obligation;
  linkedTransactions: Transaction[];
  archived?: boolean;
  timezone: string;
  onEdit: (obligation: Obligation) => void;
  onArchive: (obligation: Obligation) => void;
  onBeginLink: (obligation: Obligation) => void;
  onBeginPay: (obligation: Obligation) => void;
  onUnlink: (obligation: Obligation, transaction: Transaction) => void;
}) {
  const note = obligation.note?.trim();
  return (
    <div className="space-y-2 p-4">
      <div className="flex items-start gap-3">
        <IconBadge icon={obligation.direction === "borrowed" ? ArrowDownLeft : ArrowUpRight} tone={obligation.direction === "borrowed" ? "danger" : "categoryIncome"} />
        <div className="min-w-0 flex-1">
          <Text weight="semibold" className="truncate">{obligation.counterparty}</Text>
          <Text size="xs" tone="secondary">{obligationDirectionLabel(obligation)}</Text>
        </div>
        <Text numeric weight="bold" tone={obligation.direction === "borrowed" ? "danger" : "action"}>{formatVND(obligation.remaining_amount)}</Text>
      </div>
      <div className="flex items-center justify-between gap-3">
        <Text size="xs" tone="secondary">Đã trả {formatVND(obligation.repaid_amount)} / {formatVND(obligation.principal_amount)}</Text>
        <Text size="xs" tone="secondary">Hạn {obligation.due_on}</Text>
      </div>
      {note ? <Text size="sm" tone="secondary">{note}</Text> : null}
      {linkedTransactions.length > 0 ? (
        <div className="space-y-1">
          <Text size="xs" tone="secondary">Lịch sử trả gốc</Text>
          {linkedTransactions.map(transaction => (
            <div key={transaction.id} className="flex items-center justify-between gap-3">
              <Text size="xs" tone="secondary">{formatAccountDateTime(transaction.occurred_at, timezone)} · {formatVND(transaction.amount)}</Text>
              {!archived ? <BaseButton variant="ghost" size="sm" aria-label={`Gỡ liên kết ${transaction.id}`} onClick={() => onUnlink(obligation, transaction)}>Gỡ</BaseButton> : null}
            </div>
          ))}
        </div>
      ) : null}
      {!archived ? (
        <div className="flex flex-wrap items-center gap-2">
          {obligation.remaining_amount > 0 ? <BaseButton variant="secondary" size="sm" onClick={() => onBeginPay(obligation)}>{obligation.direction === "lent" ? "Ghi khoản được trả" : "Ghi trả nợ"}</BaseButton> : null}
          <BaseButton variant="ghost" size="sm" onClick={() => onBeginLink(obligation)}>Gắn trả gốc</BaseButton>
          <BaseButton variant="chip" size="sm" onClick={() => onEdit(obligation)}>Sửa</BaseButton>
          <BaseButton variant="chip" size="sm" onClick={() => onArchive(obligation)}>Lưu trữ</BaseButton>
        </div>
      ) : null}
    </div>
  );
}

export function ObligationEditorSheet({
  mode,
  draft,
  saving = false,
  conflict = false,
  error = "",
  onClose,
  onDraftChange,
  onSave,
}: {
  mode: "create" | "edit";
  draft: ObligationDraft;
  saving?: boolean;
  conflict?: boolean;
  error?: string;
  onClose: () => void;
  onDraftChange: (next: ObligationDraft) => void;
  onSave: () => void;
}) {
  return (
    <BaseBottomSheet
      title={mode === "create" ? "Thêm khoản vay/nợ" : "Sửa khoản vay/nợ"}
      closeLabel="Hủy"
      presentation="form"
      closingDisabled={saving}
      onClose={onClose}
      footer={<BaseButton className="w-full" disabled={saving || conflict} loading={saving} onClick={onSave}>Lưu</BaseButton>}
    >
      <div className="space-y-3">
        <SegmentedControl value={draft.direction} options={[{ value: "borrowed", label: "Tôi vay" }, { value: "lent", label: "Tôi cho vay" }]} disabled={saving} onChange={direction => onDraftChange({ ...draft, direction: direction as ObligationDirection })} />
        <AmountField label="Tiền gốc" value={draft.principal} disabled={saving} onChange={principal => onDraftChange({ ...draft, principal })} />
        <FormField label="Đối tác">
          <BaseTextInput aria-label="Đối tác" value={draft.counterparty} disabled={saving} placeholder="Tên người vay/cho vay" onChange={event => onDraftChange({ ...draft, counterparty: event.target.value })} />
        </FormField>
        <FormField label="Ngày đến hạn">
          <DateField label="Ngày đến hạn" stepper={false} value={draft.dueOn} disabled={saving} onChange={dueOn => onDraftChange({ ...draft, dueOn: dueOn.slice(0, 10) })} />
        </FormField>
        <FormField label="Ghi chú">
          <BaseTextArea aria-label="Ghi chú" rows={2} value={draft.note} disabled={saving} placeholder="Không bắt buộc" onChange={event => onDraftChange({ ...draft, note: event.target.value })} />
        </FormField>
        {mode === "edit" ? <Text size="xs" tone="secondary">Thay đổi được kiểm tra bằng phiên bản hiện tại; nếu dữ liệu đã đổi ở nơi khác, hãy hủy bản nháp, tải lại rồi mở lại khoản này.</Text> : null}
        {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
        {conflict ? <BaseButton variant="secondary" className="w-full" disabled={saving} onClick={onClose}>Hủy và tải lại</BaseButton> : null}
      </div>
    </BaseBottomSheet>
  );
}

export function RepaymentLinkSheet({
  obligation,
  candidates,
  selectedID,
  linking = false,
  error = "",
  timezone,
  onClose,
  onSelect,
  onLink,
}: {
  obligation: Obligation;
  candidates: Transaction[];
  selectedID: string;
  linking?: boolean;
  error?: string;
  timezone: string;
  onClose: () => void;
  onSelect: (transactionID: string) => void;
  onLink: () => void;
}) {
  const expected = expectedRepaymentType(obligation);
  return (
    <BaseBottomSheet
      title="Gắn giao dịch trả gốc"
      closeLabel="Đóng"
      closingDisabled={linking}
      onClose={onClose}
      footer={<BaseButton className="w-full" disabled={!selectedID || linking} loading={linking} onClick={onLink}>Gắn giao dịch</BaseButton>}
    >
      <div className="space-y-3">
        <Text weight="semibold">{obligation.counterparty}</Text>
        <Text size="sm" tone="secondary">Còn lại {formatVND(obligation.remaining_amount)} · {expected === "expense" ? "chọn khoản chi" : "chọn khoản thu"}</Text>
        <FormField label="Giao dịch">
          <BaseSelect aria-label="Chọn giao dịch trả gốc" value={selectedID} disabled={linking} onChange={event => onSelect(event.target.value)}>
            <option value="">Chọn giao dịch trả gốc</option>
            {candidates.map(transaction => <option key={transaction.id} value={transaction.id}>{repaymentOptionLabel(transaction, timezone)}</option>)}
          </BaseSelect>
        </FormField>
        {candidates.length === 0 ? <Text size="sm" tone="secondary">Chưa có giao dịch phù hợp. Tạo giao dịch thu/chi trước rồi quay lại gắn trả gốc.</Text> : null}
        {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      </div>
    </BaseBottomSheet>
  );
}

export function PayObligationSheet({
  obligation,
  wallets,
  categories,
  draft,
  loading = false,
  paying = false,
  error = "",
  onClose,
  onDraftChange,
  onSubmit,
}: {
  obligation: Obligation;
  wallets: Wallet[];
  categories: Category[];
  draft: PayObligationDraft;
  loading?: boolean;
  paying?: boolean;
  error?: string;
  onClose: () => void;
  onDraftChange: (next: PayObligationDraft) => void;
  onSubmit: () => void;
}) {
  const expected = expectedRepaymentType(obligation);
  const wallet = wallets.find(item => item.id === draft.walletID);
  const selectableCategories = payCategoryOptions(categories, expected, draft.walletID, wallet?.type);
  const category = selectableCategories.find(item => item.id === draft.categoryID);
  return (
    <BaseBottomSheet
      title={obligation.direction === "lent" ? "Ghi khoản được trả" : "Ghi trả nợ"}
      closeLabel="Đóng"
      closingDisabled={paying}
      onClose={onClose}
      footer={<BaseButton className="w-full" disabled={!draft.amount || !draft.walletID || !draft.categoryID || paying} loading={paying} onClick={onSubmit}>Ghi và gắn</BaseButton>}
    >
      <div className="space-y-3">
        <Text weight="semibold">{obligation.counterparty} · còn lại {formatVND(obligation.remaining_amount)}</Text>
        <AmountField label="Số tiền" value={draft.amount} disabled={paying} onChange={amount => onDraftChange({ ...draft, amount })} />
        <FormField label="Ví">
          <BaseSelect aria-label="Chọn ví trả gốc" value={draft.walletID} disabled={paying || loading} onChange={event => onDraftChange({ ...draft, walletID: event.target.value, categoryID: "" })}>
            <option value="">{loading ? "Đang tải ví…" : "Chọn ví"}</option>
            {wallets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </BaseSelect>
        </FormField>
        <FormField label="Danh mục">
          <BaseSelect aria-label="Chọn danh mục trả gốc" value={draft.categoryID} disabled={paying || loading} onChange={event => onDraftChange({ ...draft, categoryID: event.target.value })}>
            <option value="">{loading ? "Đang tải danh mục…" : "Chọn danh mục"}</option>
            {selectableCategories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </BaseSelect>
        </FormField>
        <FormField label="Ngày">
          <DateField label="Ngày" stepper={false} value={draft.occurredAt} disabled={paying} onChange={occurredAt => onDraftChange({ ...draft, occurredAt: occurredAt.slice(0, 10) + draft.occurredAt.slice(10) })} />
        </FormField>
        <FormField label="Ghi chú">
          <BaseTextInput aria-label="Ghi chú" value={draft.note} disabled={paying} placeholder="Không bắt buộc" onChange={event => onDraftChange({ ...draft, note: event.target.value })} />
        </FormField>
        <Text size="xs" tone="secondary">{obligation.direction === "lent" ? "Tạo một khoản thu và gắn vào khoản cho vay này." : "Tạo một khoản chi và gắn vào khoản vay này."}</Text>
        {!category && draft.categoryID ? <StatusMessage tone="danger">Danh mục đã chọn không còn dùng được cho ví này. Hãy chọn lại.</StatusMessage> : null}
        {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      </div>
    </BaseBottomSheet>
  );
}

function ObligationConfirmModal({ title, message, confirmLabel, busy = false, onCancel, onConfirm }: { title: string; message: string; confirmLabel: string; busy?: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <BaseModal label={title} onClose={busy ? () => {} : onCancel}>
      <div className="space-y-3">
        <Text weight="semibold">{title}</Text>
        <Text size="sm" tone="secondary">{message}</Text>
        <div className="flex items-center justify-end gap-2">
          <BaseButton variant="ghost" disabled={busy} onClick={onCancel}>Hủy</BaseButton>
          <BaseButton loading={busy} disabled={busy} onClick={onConfirm}>{confirmLabel}</BaseButton>
        </div>
      </div>
    </BaseModal>
  );
}

export function ObligationsPanel({ ownerID, refreshKey = 0, onChanged }: { ownerID: string; refreshKey?: number; onChanged?: () => void }) {
  const timezone = useAccountTimezone();
  const [view, setView] = useState<"active" | "archived">("active");
  const [activeRows, setActiveRows] = useState<Obligation[]>([]);
  const [archivedRows, setArchivedRows] = useState<Obligation[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editorState, setEditorState] = useState<{ mode: "create" | "edit"; obligation: Obligation | null } | null>(null);
  const [draft, setDraft] = useState<ObligationDraft>(() => initialCreateDraft(timezone));
  const [editorError, setEditorError] = useState("");
  const [editorConflict, setEditorConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [createIntent, setCreateIntent] = useState<CreateIntentState | null>(null);
  const [linkTarget, setLinkTarget] = useState<Obligation | null>(null);
  const [linkSelection, setLinkSelection] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [payTarget, setPayTarget] = useState<Obligation | null>(null);
  const [payDraft, setPayDraft] = useState<PayObligationDraft>({ amount: "", walletID: "", categoryID: "", occurredAt: "", note: "" });
  const [payIntents, setPayIntents] = useState<Record<string, PayIntentState>>({});
  const [paySupport, setPaySupport] = useState<{ loading: boolean; wallets: Wallet[]; categories: Category[] }>({ loading: false, wallets: [], categories: [] });
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState("");
  const [pendingLink, setPendingLink] = useState<{ obligationID: string; transactionID: string } | null>(null);
  const [pendingLinkError, setPendingLinkError] = useState("");
  const [retryBusy, setRetryBusy] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<Obligation | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [unlinkTarget, setUnlinkTarget] = useState<{ obligation: Obligation; transaction: Transaction } | null>(null);
  const [unlinkBusy, setUnlinkBusy] = useState(false);
  // The owner that the painted rows, rows' dialogs and async state belong to.
  // It advances only with the data it describes, so the first render after a
  // prop-only owner change (before the clearing effect runs) cannot show the
  // previous owner's rows or dialogs.
  const [stateOwner, setStateOwner] = useState(ownerID);

  // Generation guard: responses from an abandoned load (owner switch, refresh,
  // logout) never paint, mirroring the native loadGeneration contract.
  const generationRef = useRef(0);
  const ownerRef = useRef(ownerID);
  // Current owner updates during render, so a callback that resolves between
  // the owner-change render and its effect already sees the new owner.
  const currentOwnerRef = useRef(ownerID);
  currentOwnerRef.current = ownerID;
  // Every owner change, logout or unmount rotates this session. A mutation
  // captures it before awaiting and may only touch state/load/onChanged while
  // its session and owner are still current.
  const mutationSessionRef = useRef(0);
  const viewRef = useRef(view);
  viewRef.current = view;

  const operationIsCurrent = (operationOwner: string, session: number) =>
    currentOwnerRef.current === operationOwner && mutationSessionRef.current === session;

  const load = useCallback(async () => {
    const generation = ++generationRef.current;
    const loadOwner = currentOwnerRef.current;
    setLoading(true);
    const [active, archived, ledger] = await Promise.allSettled([fetchObligations(), fetchObligations(true), fetchTransactions()]);
    if (generationRef.current !== generation || currentOwnerRef.current !== loadOwner) return;
    if (active.status === "fulfilled") setActiveRows(active.value);
    if (archived.status === "fulfilled") setArchivedRows(archived.value);
    if (ledger.status === "fulfilled") setTransactions(ledger.value);
    const primary = viewRef.current === "archived" ? archived : active;
    setError(primary.status === "rejected" ? (viewRef.current === "archived" ? "Không tải được các khoản đã lưu trữ." : "Không tải được sổ nợ.") : "");
    setStateOwner(loadOwner);
    setLoading(false);
  }, []);

  // Unmount/logout invalidates every pending mutation completion so a late
  // write cannot clear a newer owner's lock or trigger its reload.
  useEffect(() => () => { mutationSessionRef.current += 1; }, []);

  useEffect(() => {
    const ownerChanged = ownerRef.current !== ownerID;
    ownerRef.current = ownerID;
    if (ownerChanged) {
      // Reset every view, draft, dialog and mutation lock so no previous-owner
      // row can repaint and no old completion can touch the new owner.
      mutationSessionRef.current += 1;
      setView("active");
      setActiveRows([]);
      setArchivedRows([]);
      setTransactions([]);
      setError("");
      setPendingLink(null);
      setPendingLinkError("");
      setPayIntents({});
      setLinkTarget(null);
      setPayTarget(null);
      setEditorState(null);
      setEditorConflict(false);
      setEditorError("");
      setCreateIntent(null);
      setArchiveTarget(null);
      setUnlinkTarget(null);
      setSaving(false);
      setLinking(false);
      setPaying(false);
      setRetryBusy(false);
      setArchiveBusy(false);
      setUnlinkBusy(false);
      setPayError("");
      setPaySupport({ loading: false, wallets: [], categories: [] });
    }
    void load();
  }, [ownerID, refreshKey, load]);

  const stateIsCurrent = stateOwner === ownerID;
  const rows = stateIsCurrent ? (view === "archived" ? archivedRows : activeRows) : [];
  const visibleView = stateIsCurrent ? view : "active";
  const visibleError = stateIsCurrent ? error : "";
  const visiblePendingLink = stateIsCurrent ? pendingLink : null;
  const visiblePendingLinkError = stateIsCurrent ? pendingLinkError : "";
  const visibleEditorState = stateIsCurrent ? editorState : null;
  const visibleLinkTarget = stateIsCurrent ? linkTarget : null;
  const visiblePayTarget = stateIsCurrent ? payTarget : null;
  const visibleArchiveTarget = stateIsCurrent ? archiveTarget : null;
  const visibleUnlinkTarget = stateIsCurrent ? unlinkTarget : null;
  const showLoading = !stateIsCurrent || (loading && rows.length === 0);

  const allLinkedIDs = useMemo(() => {
    const ids = new Set<string>();
    for (const row of [...activeRows, ...archivedRows]) for (const id of row.repayment_transaction_ids ?? []) ids.add(id);
    if (pendingLink) ids.add(pendingLink.transactionID);
    return ids;
  }, [activeRows, archivedRows, pendingLink]);

  const linkCandidates = useMemo(() => (linkTarget ? repaymentCandidates(linkTarget, transactions, allLinkedIDs) : []), [linkTarget, transactions, allLinkedIDs]);

  const beginCreate = () => {
    // A pending create key + frozen draft survive close/reopen; the editor
    // restores them so an ambiguous timeout can never yield a second debt.
    // The key clears on confirmed success or owner switch, and rotates when
    // the resubmitted payload changes (see nextObligationCreateIntent).
    setEditorState({ mode: "create", obligation: null });
    setDraft(createIntent ? createIntent.ui : initialCreateDraft(timezone));
    setEditorError("");
    setEditorConflict(false);
  };

  const beginEdit = (obligation: Obligation) => {
    setEditorState({ mode: "edit", obligation });
    setDraft(initialEditDraft(obligation));
    setEditorError("");
    setEditorConflict(false);
  };

  const closeEditor = () => {
    if (saving) return;
    const wasConflict = editorConflict;
    setEditorState(null);
    setEditorConflict(false);
    setEditorError("");
    if (wasConflict) void load();
  };

  const saveEditor = async () => {
    if (!editorState || saving) return;
    const parsed = parseObligationDraft(draft.direction, draft.principal, draft.counterparty, draft.dueOn, draft.note);
    if (!parsed) {
      setEditorError("Nhập chiều vay, tiền gốc, đối tác và ngày đến hạn hợp lệ.");
      return;
    }
    setSaving(true);
    const mode = editorState.mode;
    const target = editorState.obligation;
    const session = mutationSessionRef.current;
    const operationOwner = currentOwnerRef.current;
    const current = () => operationIsCurrent(operationOwner, session);
    try {
      if (mode === "create") {
        const intent = nextObligationCreateIntent(createIntent, parsed);
        setCreateIntent({ ...intent, ui: draft });
        await createObligation(parsed, intent.key);
      } else if (target) {
        await updateObligation(target.id, { ...parsed, expected_version: target.version });
      } else {
        return;
      }
      if (!current()) return;
      setEditorState(null);
      setEditorConflict(false);
      setEditorError("");
      if (mode === "create") setCreateIntent(null);
      await load();
      if (!current()) return;
      onChanged?.();
    } catch (nextError) {
      if (!current()) return;
      if (mode === "edit" && isObligationConflictError(nextError)) {
        setEditorConflict(true);
        setEditorError("Khoản vay đã được thay đổi ở nơi khác. Hãy tải lại phiên bản mới trước khi sửa tiếp.");
      } else {
        setEditorError(nextError instanceof Error && nextError.message ? nextError.message : "Không lưu được khoản vay/nợ. Dữ liệu nhập vẫn được giữ lại.");
      }
    } finally {
      if (current()) setSaving(false);
    }
  };

  const confirmArchive = async () => {
    if (!archiveTarget || archiveBusy) return;
    const target = archiveTarget;
    const session = mutationSessionRef.current;
    const operationOwner = currentOwnerRef.current;
    const current = () => operationIsCurrent(operationOwner, session);
    setArchiveBusy(true);
    try {
      await archiveObligation(target.id, target.version);
      if (!current()) return;
      setArchiveTarget(null);
      await load();
      if (!current()) return;
      onChanged?.();
    } catch (nextError) {
      if (!current()) return;
      setArchiveTarget(null);
      setError(isObligationConflictError(nextError) ? "Không thể lưu trữ khoản vay/nợ. Dữ liệu có thể đã thay đổi; hãy tải lại rồi thử lại." : "Không thể lưu trữ khoản vay/nợ. Cần kết nối mạng.");
    } finally {
      if (current()) setArchiveBusy(false);
    }
  };

  const beginLink = (obligation: Obligation) => {
    setLinkTarget(obligation);
    setLinkSelection("");
    setLinkError("");
  };

  const confirmLink = async () => {
    if (!linkTarget || !linkSelection || linking) return;
    const session = mutationSessionRef.current;
    const operationOwner = currentOwnerRef.current;
    const current = () => operationIsCurrent(operationOwner, session);
    setLinking(true);
    try {
      await linkObligationRepayment(linkTarget.id, linkSelection);
      if (!current()) return;
      setLinkTarget(null);
      setLinkSelection("");
      setLinkError("");
      await load();
      if (!current()) return;
      onChanged?.();
    } catch {
      if (!current()) return;
      setLinkError("Không thể gắn giao dịch trả gốc. Hãy kiểm tra chiều giao dịch và số còn lại.");
    } finally {
      if (current()) setLinking(false);
    }
  };

  const beginPay = (obligation: Obligation) => {
    // An ambiguous timeout may already have committed the previous submit for
    // this obligation; its own slot (never overwritten by another
    // obligation's payment) keeps the key and frozen payload for reopen+retry.
    const retained = payIntents[obligation.id];
    setPayTarget(obligation);
    setPayDraft(retained ? retained.ui : { amount: String(obligation.remaining_amount), walletID: "", categoryID: "", occurredAt: localDateTimeAt(new Date(), timezone), note: "" });
    setPayError("");
    setPaySupport({ loading: true, wallets: [], categories: [] });
    const session = mutationSessionRef.current;
    const operationOwner = currentOwnerRef.current;
    const current = () => operationIsCurrent(operationOwner, session);
    Promise.all([fetchWallets(), fetchCategories()])
      .then(([wallets, categories]) => {
        if (!current()) return;
        setPaySupport({ loading: false, wallets: payWalletOptions(wallets), categories });
      })
      .catch(() => {
        if (!current()) return;
        setPaySupport({ loading: false, wallets: [], categories: [] });
        setPayError("Không tải được Ví và Nhóm. Hãy thử lại.");
      });
  };

  const submitPay = async () => {
    if (!payTarget || paying) return;
    const amount = Number(payDraft.amount.replace(/[^\d]/g, ""));
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > payTarget.remaining_amount) {
      setPayError("Nhập số tiền lớn hơn 0 và không vượt quá số còn lại.");
      return;
    }
    if (!payDraft.walletID || !payDraft.categoryID) {
      setPayError("Hãy chọn ví và danh mục.");
      return;
    }
    let occurredAt = "";
    try {
      occurredAt = instantFromLocalDateTime(payDraft.occurredAt, timezone);
    } catch {
      setPayError("Ngày giờ không hợp lệ.");
      return;
    }
    const note = payDraft.note.trim();
    const payloadDraft: ObligationRepaymentDraft = {
      wallet_id: payDraft.walletID,
      category_id: payDraft.categoryID,
      amount,
      occurred_at: occurredAt,
      note: note ? note : undefined,
    };
    const intent = upsertObligationPayIntent(payIntents, payTarget.id, payloadDraft);
    setPayIntents(current => ({ ...current, [payTarget.id]: { ...intent, ui: payDraft } }));
    setPaying(true);
    const target = payTarget;
    const session = mutationSessionRef.current;
    const operationOwner = currentOwnerRef.current;
    const current = () => operationIsCurrent(operationOwner, session);
    try {
      const outcome = await recordObligationRepayment(target, payloadDraft, intent.key);
      if (!current()) return;
      if (outcome.status === "linked") {
        setPayTarget(null);
        setPayError("");
        setPayIntents(current => clearObligationPayIntentSlot(current, target.id));
      } else {
        // The wallet transaction exists; only the link failed. Drop this
        // obligation's create intent and keep the created id: every retry
        // re-links the same row.
        setPendingLink({ obligationID: target.id, transactionID: outcome.transaction.id });
        setPendingLinkError("");
        setPayTarget(null);
        setPayError("");
        setPayIntents(current => clearObligationPayIntentSlot(current, target.id));
      }
      await load();
      if (!current()) return;
      onChanged?.();
    } catch (nextError) {
      if (!current()) return;
      // Keep the intent: the server may have committed, so only a reused retry
      // of the same draft is safe; changing the draft mints a fresh key on next submit.
      setPayError(nextError instanceof Error && nextError.message ? nextError.message : "Không ghi được giao dịch. Cần kết nối mạng.");
    } finally {
      if (current()) setPaying(false);
    }
  };

  const retryPendingLink = async () => {
    if (!pendingLink || retryBusy) return;
    setRetryBusy(true);
    const pending = pendingLink;
    const session = mutationSessionRef.current;
    const operationOwner = currentOwnerRef.current;
    const current = () => operationIsCurrent(operationOwner, session);
    try {
      await linkObligationRepayment(pending.obligationID, pending.transactionID);
      if (!current()) return;
      setPendingLink(null);
      setPendingLinkError("");
      await load();
      if (!current()) return;
      onChanged?.();
    } catch {
      if (!current()) return;
      setPendingLinkError("Chưa gắn được giao dịch vào khoản này. Thử lại giúp không tạo thêm giao dịch mới.");
    } finally {
      if (current()) setRetryBusy(false);
    }
  };

  const confirmUnlink = async () => {
    if (!unlinkTarget || unlinkBusy) return;
    setUnlinkBusy(true);
    const target = unlinkTarget;
    const session = mutationSessionRef.current;
    const operationOwner = currentOwnerRef.current;
    const current = () => operationIsCurrent(operationOwner, session);
    try {
      await unlinkObligationRepayment(target.obligation.id, target.transaction.id);
      if (!current()) return;
      setUnlinkTarget(null);
      await load();
      if (!current()) return;
      onChanged?.();
    } catch {
      if (!current()) return;
      setUnlinkTarget(null);
      setError("Không thể gỡ liên kết. Cần kết nối mạng.");
    } finally {
      if (current()) setUnlinkBusy(false);
    }
  };

  return (
    <section className="space-y-3" aria-label="Sổ nợ">
      <ScreenHeader title="Sổ nợ" subtitle="Theo dõi khoản tôi vay và tôi cho vay. Gắn giao dịch trả gốc để cập nhật số còn lại." action={<div className="flex items-center gap-2"><BaseButton variant="chip" size="sm" onClick={() => void load()}>Làm mới</BaseButton><BaseButton variant="chip" size="sm" onClick={beginCreate}>Thêm</BaseButton></div>} />
      {visibleError && rows.length > 0 ? <StatusMessage tone="danger">{visibleError}</StatusMessage> : null}
      {visiblePendingLink ? (
        <SurfaceCard padding="md" tone={visiblePendingLinkError ? "danger" : "default"} role="status">
          <Text tone="secondary">Đã ghi giao dịch nhưng chưa gắn được vào khoản này.</Text>
          {visiblePendingLinkError ? <Text tone="danger">{visiblePendingLinkError}</Text> : null}
          <BaseButton className="mt-2 w-full" variant="secondary" size="sm" loading={retryBusy} disabled={retryBusy} onClick={() => void retryPendingLink()}>Gắn lại</BaseButton>
        </SurfaceCard>
      ) : null}
      <SegmentedControl value={visibleView} options={[{ value: "active", label: "Đang theo dõi" }, { value: "archived", label: "Đã lưu trữ" }]} onChange={next => setView(next)} />
      {showLoading ? (
        <StatusMessage>Đang tải sổ nợ…</StatusMessage>
      ) : visibleError && rows.length === 0 ? (
        <ObligationsErrorState message={visibleError} onRetry={() => void load()} />
      ) : rows.length === 0 ? (
        <ObligationsEmptyState archived={visibleView === "archived"} />
      ) : (
        <SurfaceCard padding="none">
          {rows.map((obligation, index) => (
            <Fragment key={obligation.id}>
              {index > 0 ? <Divider /> : null}
              <ObligationRowCard obligation={obligation} linkedTransactions={linkedRepaymentTransactions(obligation, transactions)} archived={visibleView === "archived"} timezone={timezone} onEdit={beginEdit} onArchive={setArchiveTarget} onBeginLink={beginLink} onBeginPay={beginPay} onUnlink={(row, transaction) => setUnlinkTarget({ obligation: row, transaction })} />
            </Fragment>
          ))}
        </SurfaceCard>
      )}
      {visibleEditorState ? (
        <ObligationEditorSheet mode={visibleEditorState.mode} draft={draft} saving={saving} conflict={editorConflict} error={editorError} onClose={closeEditor} onDraftChange={setDraft} onSave={() => void saveEditor()} />
      ) : null}
      {visibleLinkTarget ? (
        <RepaymentLinkSheet obligation={visibleLinkTarget} candidates={linkCandidates} selectedID={linkSelection} linking={linking} error={linkError} timezone={timezone} onClose={() => { if (!linking) { setLinkTarget(null); setLinkError(""); } }} onSelect={setLinkSelection} onLink={() => void confirmLink()} />
      ) : null}
      {visiblePayTarget ? (
        <PayObligationSheet obligation={visiblePayTarget} wallets={paySupport.wallets} categories={paySupport.categories} draft={payDraft} loading={paySupport.loading} paying={paying} error={payError} onClose={() => { if (!paying) { setPayTarget(null); setPayError(""); } }} onDraftChange={setPayDraft} onSubmit={() => void submitPay()} />
      ) : null}
      {visibleArchiveTarget ? (
        <ObligationConfirmModal title="Lưu trữ khoản vay?" message="Lịch sử trả gốc được giữ lại. Khoản này sẽ không còn xuất hiện trong danh sách đang theo dõi." confirmLabel="Lưu trữ" busy={archiveBusy} onCancel={() => setArchiveTarget(null)} onConfirm={() => void confirmArchive()} />
      ) : null}
      {visibleUnlinkTarget ? (
        <ObligationConfirmModal title="Gỡ liên kết trả gốc?" message="Giao dịch vẫn nằm trong sổ; chỉ số tiền còn nợ của khoản này tăng lại." confirmLabel="Gỡ liên kết" busy={unlinkBusy} onCancel={() => setUnlinkTarget(null)} onConfirm={() => void confirmUnlink()} />
      ) : null}
    </section>
  );
}
