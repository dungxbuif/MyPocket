import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Inbox, Landmark, Plus, Trash2 } from "lucide-react";
import { BaseButton } from "../atoms/BaseButton";
import { BaseModal } from "../atoms/BaseModal";
import { Divider } from "../atoms/Divider";
import { FormField, BaseSelect, BaseTextInput } from "../atoms/FormField";
import { Heading } from "../atoms/Heading";
import { IconBadge } from "../atoms/IconBadge";
import { IconButton } from "../atoms/IconButton";
import { SectionTitle } from "../atoms/SectionTitle";
import { StatusBadge } from "../atoms/StatusBadge";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { BaseBottomSheet } from "../molecules/BaseBottomSheet";
import { ScreenHeader } from "../molecules/ScreenHeader";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { fetchCategories, type Category } from "../../services/categories";
import { fetchWallets, type Wallet } from "../../services/wallets";
import {
  approveBankNotificationImport,
  bankImportAmountLabel,
  bankImportDateLabel,
  bankImportStatusLabel,
  bankImportStatusTone,
  bankImportTypeLabel,
  BankImportRequestGate,
  bankMappingModeLabel,
  clearBankImportApprovalIntentSlot,
  createBankNotificationMapping,
  deleteBankNotificationMapping,
  EMPTY_BANK_MAPPING_DRAFT,
  fetchBankNotificationImports,
  fetchBankNotificationMappings,
  isBankImportConflictError,
  isBankImportNotFoundError,
  isBankImportPending,
  isMaskedBankAccountIdentifier,
  parseBankMappingDraft,
  pruneBankImportApprovalIntents,
  rejectBankNotificationImport,
  upsertBankImportApprovalIntent,
  type BankImportApprovalDraft,
  type BankImportApprovalIntentSlots,
  type BankMappingDraft,
  type BankNotificationImport,
  type BankNotificationMapping,
} from "../../services/bankNotificationImports";

const LOAD_ERROR = "Không thể tải thông báo ngân hàng.";
const APPROVAL_ERROR = "Không duyệt được giao dịch này.";
const APPROVAL_CONFLICT = "Thông báo này đã được xử lý hoặc không còn chờ duyệt. Đã tải lại danh sách.";
const REJECT_ERROR = "Không bỏ qua được thông báo này.";
const REJECT_CONFLICT = "Thông báo này không còn chờ duyệt. Đã tải lại danh sách.";
const MAPPING_SAVE_ERROR = "Không lưu được mapping.";
const MAPPING_DELETE_ERROR = "Không xóa được mapping.";

export type BankImportsState = {
  ownerID: string;
  imports: BankNotificationImport[];
  wallets: Wallet[];
  categories: Category[];
  mappings: BankNotificationMapping[];
  loading: boolean;
  error: string;
};

export type BankImportsAction =
  | { type: "reset"; ownerID: string }
  | { type: "loading" }
  | { type: "loaded"; ownerID: string; imports: BankNotificationImport[]; wallets: Wallet[]; categories: Category[]; mappings: BankNotificationMapping[] }
  | { type: "failed"; message: string }
  | { type: "import"; item: BankNotificationImport }
  | { type: "mappings"; mappings: BankNotificationMapping[] }
  | { type: "error"; message: string };

export function initialBankImportsState(ownerID = ""): BankImportsState {
  return { ownerID, imports: [], wallets: [], categories: [], mappings: [], loading: true, error: "" };
}

/**
 * View-state contract. `reset` clears every previous-owner row and reference
 * list before the next load resolves; `import` replaces one server-confirmed
 * row without dropping rows that arrived meanwhile.
 */
export function bankImportsReducer(state: BankImportsState, action: BankImportsAction): BankImportsState {
  switch (action.type) {
    case "reset":
      return initialBankImportsState(action.ownerID);
    case "loading":
      return { ...state, loading: true, error: "" };
    case "loaded":
      return {
        ownerID: action.ownerID,
        imports: action.imports,
        wallets: action.wallets,
        categories: action.categories,
        mappings: action.mappings,
        loading: false,
        error: "",
      };
    case "failed":
      return { ...state, loading: false, error: action.message };
    case "import":
      return { ...state, error: "", imports: state.imports.map(item => (item.id === action.item.id ? action.item : item)) };
    case "mappings":
      return { ...state, mappings: action.mappings };
    case "error":
      return { ...state, error: action.message };
    default:
      return state;
  }
}

type BusyImport = { id: string; action: "approve" | "reject" };

export function BankNotificationImportsPanel({ ownerID = "", refreshKey = 0, onChanged }: { ownerID?: string; refreshKey?: number; onChanged?: () => void }) {
  const timezone = useAccountTimezone();
  const [state, dispatch] = useReducer(bankImportsReducer, ownerID, initialBankImportsState);
  const gateRef = useRef<BankImportRequestGate | null>(null);
  if (gateRef.current === null) gateRef.current = new BankImportRequestGate(ownerID);
  const ownerRef = useRef(ownerID);
  const approvalSlotsRef = useRef<BankImportApprovalIntentSlots>({});
  const [drafts, setDrafts] = useState<Record<string, BankImportApprovalDraft>>({});
  const [busyImport, setBusyImport] = useState<BusyImport | null>(null);
  const [mappingDraft, setMappingDraft] = useState<BankMappingDraft>(EMPTY_BANK_MAPPING_DRAFT);
  const [mappingFormOpen, setMappingFormOpen] = useState(false);
  const [mappingSaving, setMappingSaving] = useState(false);
  const [mappingError, setMappingError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<BankNotificationMapping | null>(null);
  const [mappingDeleting, setMappingDeleting] = useState(false);

  const load = useCallback(async () => {
    const gate = gateRef.current as BankImportRequestGate;
    const key = gate.start(ownerRef.current);
    dispatch({ type: "loading" });
    try {
      const [imports, wallets, categories, mappings] = await Promise.all([
        fetchBankNotificationImports(),
        fetchWallets(),
        fetchCategories(),
        fetchBankNotificationMappings(),
      ]);
      if (!gate.accepts(key)) return;
      approvalSlotsRef.current = pruneBankImportApprovalIntents(approvalSlotsRef.current, imports);
      dispatch({ type: "loaded", ownerID: ownerRef.current, imports, wallets, categories, mappings });
    } catch {
      if (!gate.accepts(key)) return;
      dispatch({ type: "failed", message: LOAD_ERROR });
    }
  }, []);

  useEffect(() => {
    if (ownerRef.current !== ownerID) {
      ownerRef.current = ownerID;
      approvalSlotsRef.current = {};
      setDrafts({});
      setBusyImport(null);
      setMappingDraft(EMPTY_BANK_MAPPING_DRAFT);
      setMappingFormOpen(false);
      setMappingSaving(false);
      setMappingError("");
      setDeleteTarget(null);
      setMappingDeleting(false);
      dispatch({ type: "reset", ownerID });
    }
    void load();
  }, [ownerID, refreshKey, load]);

  const draftFor = (item: BankNotificationImport): BankImportApprovalDraft => drafts[item.id] ?? {
    walletID: item.wallet_id ?? "",
    categoryID: item.category_id ?? "",
  };

  const closeMappingForm = () => {
    setMappingFormOpen(false);
    setMappingDraft(EMPTY_BANK_MAPPING_DRAFT);
    setMappingError("");
  };

  const approve = async (item: BankNotificationImport) => {
    if (!isBankImportPending(item) || busyImport) return;
    const draft = draftFor(item);
    if (!draft.walletID || !draft.categoryID) {
      dispatch({ type: "error", message: "Chọn ví và danh mục trước khi duyệt." });
      return;
    }
    const requestOwner = ownerRef.current;
    const slots = upsertBankImportApprovalIntent(approvalSlotsRef.current, item.id, draft);
    approvalSlotsRef.current = slots;
    const key = slots[item.id].key;
    setBusyImport({ id: item.id, action: "approve" });
    try {
      const updated = await approveBankNotificationImport(item.id, draft, key);
      if (requestOwner !== ownerRef.current) return;
      approvalSlotsRef.current = clearBankImportApprovalIntentSlot(approvalSlotsRef.current, item.id);
      dispatch({ type: "import", item: updated });
      onChanged?.();
      await load();
    } catch (error) {
      if (requestOwner !== ownerRef.current) return;
      if (isBankImportConflictError(error)) {
        await load();
        if (requestOwner === ownerRef.current) dispatch({ type: "error", message: APPROVAL_CONFLICT });
      } else {
        dispatch({ type: "error", message: APPROVAL_ERROR });
      }
    } finally {
      if (requestOwner === ownerRef.current) setBusyImport(null);
    }
  };

  const reject = async (item: BankNotificationImport) => {
    if (!isBankImportPending(item) || busyImport) return;
    const requestOwner = ownerRef.current;
    setBusyImport({ id: item.id, action: "reject" });
    try {
      const updated = await rejectBankNotificationImport(item.id);
      if (requestOwner !== ownerRef.current) return;
      approvalSlotsRef.current = clearBankImportApprovalIntentSlot(approvalSlotsRef.current, item.id);
      dispatch({ type: "import", item: updated });
      onChanged?.();
      await load();
    } catch (error) {
      if (requestOwner !== ownerRef.current) return;
      if (isBankImportConflictError(error)) {
        await load();
        if (requestOwner === ownerRef.current) dispatch({ type: "error", message: REJECT_CONFLICT });
      } else {
        dispatch({ type: "error", message: REJECT_ERROR });
      }
    } finally {
      if (requestOwner === ownerRef.current) setBusyImport(null);
    }
  };

  const submitMapping = async () => {
    const parsed = parseBankMappingDraft(mappingDraft);
    if (!parsed.ok) {
      setMappingError(parsed.error);
      return;
    }
    const requestOwner = ownerRef.current;
    setMappingSaving(true);
    setMappingError("");
    try {
      await createBankNotificationMapping(parsed.input);
      if (requestOwner !== ownerRef.current) return;
      setMappingDraft(EMPTY_BANK_MAPPING_DRAFT);
      setMappingFormOpen(false);
      await load();
      onChanged?.();
    } catch {
      if (requestOwner === ownerRef.current) setMappingError(MAPPING_SAVE_ERROR);
    } finally {
      if (requestOwner === ownerRef.current) setMappingSaving(false);
    }
  };

  const confirmDeleteMapping = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const requestOwner = ownerRef.current;
    setMappingDeleting(true);
    setMappingError("");
    try {
      try {
        await deleteBankNotificationMapping(target.id);
      } catch (error) {
        if (!isBankImportNotFoundError(error)) throw error;
      }
      if (requestOwner !== ownerRef.current) return;
      setDeleteTarget(null);
      await load();
      onChanged?.();
    } catch {
      if (requestOwner === ownerRef.current) setMappingError(MAPPING_DELETE_ERROR);
    } finally {
      if (requestOwner === ownerRef.current) setMappingDeleting(false);
    }
  };

  const ownerMatches = state.ownerID === ownerID;
  const imports = ownerMatches ? state.imports : [];
  const wallets = ownerMatches ? state.wallets : [];
  const categories = ownerMatches ? state.categories : [];
  const mappings = ownerMatches ? state.mappings : [];
  const loading = state.loading || !ownerMatches;
  const error = ownerMatches ? state.error : "";
  const hasImports = imports.length > 0;
  const firstLoad = loading && !hasImports;
  const showMappings = !firstLoad && (!error || mappings.length > 0 || wallets.length > 0);

  return (
    <div className="space-y-4">
      <ScreenHeader
        title="Thông báo ngân hàng"
        action={<BaseButton variant="chip" size="sm" loading={loading} loadingLabel="Đang tải..." onClick={() => void load()}>Làm mới</BaseButton>}
      />
      {loading && !hasImports ? <BankImportsLoadingState /> : null}
      {error && hasImports ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      {!loading && error && !hasImports ? <BankImportsErrorState message={error} onRetry={() => void load()} /> : null}
      {!loading && !error && !hasImports ? <BankImportsEmptyState /> : null}
      {hasImports ? (
        <section aria-label="Thông báo ngân hàng đã nhận" className="space-y-3">
          {imports.map(item => (
            <BankImportRow
              key={item.id}
              item={item}
              wallets={wallets}
              categories={categories}
              draft={draftFor(item)}
              busyAction={busyImport?.id === item.id ? busyImport.action : null}
              busy={busyImport !== null}
              onDraftChange={patch => setDrafts(current => {
                const base = current[item.id] ?? { walletID: item.wallet_id ?? "", categoryID: item.category_id ?? "" };
                return { ...current, [item.id]: { ...base, ...patch } };
              })}
              onApprove={() => void approve(item)}
              onReject={() => void reject(item)}
              timezone={timezone}
            />
          ))}
        </section>
      ) : null}
      {showMappings ? <BankImportMappingsSection
        mappings={mappings}
        wallets={wallets}
        categories={categories}
        onAdd={() => {
          setMappingDraft(EMPTY_BANK_MAPPING_DRAFT);
          setMappingError("");
          setMappingFormOpen(true);
        }}
        onDelete={mapping => {
          setMappingError("");
          setDeleteTarget(mapping);
        }}
      /> : null}
      {mappingError && !mappingFormOpen ? <StatusMessage tone="danger">{mappingError}</StatusMessage> : null}
      {mappingFormOpen ? (
        <BaseBottomSheet title="Thêm mapping" closeLabel="Đóng" onClose={closeMappingForm} closingDisabled={mappingSaving}>
          <BankImportMappingCreateForm
            draft={mappingDraft}
            wallets={wallets}
            categories={categories}
            saving={mappingSaving}
            error={mappingError}
            onChange={next => setMappingDraft(next)}
            onSubmit={() => void submitMapping()}
            onCancel={closeMappingForm}
          />
        </BaseBottomSheet>
      ) : null}
      {deleteTarget ? (
        <BankImportMappingDeleteDialog
          mapping={deleteTarget}
          deleting={mappingDeleting}
          error={mappingError}
          onCancel={() => {
            if (!mappingDeleting) setDeleteTarget(null);
          }}
          onConfirm={() => void confirmDeleteMapping()}
        />
      ) : null}
    </div>
  );
}

export function BankImportsLoadingState() {
  return <StatusMessage>Đang tải thông báo ngân hàng...</StatusMessage>;
}

export function BankImportsEmptyState() {
  return (
    <SurfaceCard padding="md">
      <Text weight="bold">Chưa có thông báo ngân hàng</Text>
      <Text tone="secondary" className="mt-1">Chạy phím tắt Apple để gửi thông báo vào MyPocket.</Text>
    </SurfaceCard>
  );
}

export function BankImportsErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <SurfaceCard padding="md" tone="danger" role="alert">
      <Text weight="bold" tone="danger">Không tải được thông báo ngân hàng</Text>
      <Text tone="danger" className="mt-1">{message}</Text>
      <BaseButton variant="outline" size="sm" className="mt-3" onClick={onRetry}>Thử lại</BaseButton>
    </SurfaceCard>
  );
}

export function BankImportRow({
  item,
  wallets,
  categories,
  draft,
  busyAction,
  busy,
  onDraftChange,
  onApprove,
  onReject,
  timezone,
}: {
  item: BankNotificationImport;
  wallets: Wallet[];
  categories: Category[];
  draft: BankImportApprovalDraft;
  busyAction: "approve" | "reject" | null;
  busy: boolean;
  onDraftChange: (patch: Partial<BankImportApprovalDraft>) => void;
  onApprove: () => void;
  onReject: () => void;
  timezone: string;
}) {
  const pending = isBankImportPending(item);
  const walletOptions = wallets.filter(wallet => wallet.type !== "credit");
  const kind = item.type === "income" ? "income" : "expense";
  const categoryOptions = categories.filter(category => category.kind === kind && category.is_active !== false);
  const amount = bankImportAmountLabel(item.amount);
  const amountLine = item.amount ? `${amount} · ${bankImportTypeLabel(item.type)}` : amount;

  return (
    <SurfaceCard padding="md" role="article" aria-label={`Thông báo từ ${item.source_application}`}>
      <div className="flex items-start gap-3">
        <IconBadge icon={Inbox} size="sm" tone={pending ? "warning" : "neutral"} />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text weight="semibold" className="break-words">{item.source_application}</Text>
            <StatusBadge label={bankImportStatusLabel(item.status)} tone={bankImportStatusTone(item.status)} />
          </div>
          <Text numeric weight="bold">{amountLine}</Text>
          <Text size="xs" tone="secondary">
            {item.account_identifier ? `TK ${item.account_identifier} · ` : ""}
            {bankImportDateLabel(item.occurred_at, timezone)}
          </Text>
        </div>
      </div>
      {pending ? (
        <div className="mt-3 space-y-3">
          <FormField label="Ví">
            <BaseSelect
              aria-label={`Ví cho thông báo từ ${item.source_application}`}
              value={draft.walletID}
              disabled={busy}
              onChange={event => onDraftChange({ walletID: event.target.value })}
            >
              <option value="">Chọn ví</option>
              {walletOptions.map(wallet => <option key={wallet.id} value={wallet.id}>{wallet.name}</option>)}
            </BaseSelect>
          </FormField>
          <FormField label="Danh mục">
            <BaseSelect
              aria-label={`Danh mục cho thông báo từ ${item.source_application}`}
              value={draft.categoryID}
              disabled={busy}
              onChange={event => onDraftChange({ categoryID: event.target.value })}
            >
              <option value="">Chọn danh mục</option>
              {categoryOptions.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
            </BaseSelect>
          </FormField>
          <div className="flex flex-wrap gap-2">
            <BaseButton
              onClick={onApprove}
              loading={busyAction === "approve"}
              disabled={busy || !draft.walletID || !draft.categoryID}
            >
              Duyệt
            </BaseButton>
            <BaseButton variant="outline" onClick={onReject} loading={busyAction === "reject"} disabled={busy}>
              Bỏ qua
            </BaseButton>
          </div>
        </div>
      ) : null}
    </SurfaceCard>
  );
}

export function BankImportMappingsSection({
  mappings,
  wallets,
  categories,
  onAdd,
  onDelete,
}: {
  mappings: BankNotificationMapping[];
  wallets: Wallet[];
  categories: Category[];
  onAdd: () => void;
  onDelete: (mapping: BankNotificationMapping) => void;
}) {
  return (
    <section aria-label="Mapping nhập tự động" className="space-y-2">
      <SectionTitle title="Mapping nhập tự động" />
      <SurfaceCard padding="none">
        {mappings.length === 0 ? (
          <div className="p-4">
            <Text weight="semibold">Chưa có mapping nhập tự động.</Text>
            <Text size="xs" tone="secondary" className="mt-1">Mapping ghép một ứng dụng ngân hàng và số tài khoản với ví, danh mục cố định.</Text>
          </div>
        ) : (
          mappings.map((mapping, index) => (
            <div key={mapping.id}>
              {index > 0 ? <Divider /> : null}
              <BankImportMappingRow mapping={mapping} wallets={wallets} categories={categories} onDelete={onDelete} />
            </div>
          ))
        )}
      </SurfaceCard>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Text size="xs" tone="secondary" className="max-w-xs">Phản hồi API luôn che số tài khoản. Để đổi mapping, xóa rồi tạo lại bằng số đầy đủ.</Text>
        <BaseButton variant="outline" size="sm" onClick={onAdd}>
          <Plus size={16} aria-hidden="true" /> Thêm mapping
        </BaseButton>
      </div>
    </section>
  );
}

export function BankImportMappingRow({
  mapping,
  wallets,
  categories,
  onDelete,
}: {
  mapping: BankNotificationMapping;
  wallets: Wallet[];
  categories: Category[];
  onDelete: (mapping: BankNotificationMapping) => void;
}) {
  const walletName = wallets.find(wallet => wallet.id === mapping.wallet_id)?.name ?? "Ví không còn tồn tại";
  const categoryName = categories.find(category => category.id === mapping.category_id)?.name ?? "Danh mục không còn tồn tại";
  return (
    <div className="flex items-start gap-3 p-4">
      <IconBadge icon={Landmark} size="sm" tone="neutral" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Text weight="semibold" className="break-words">{mapping.source_application}</Text>
          <StatusBadge label={bankMappingModeLabel(mapping.mode)} tone={mapping.mode === "automatic" ? "success" : "muted"} />
        </div>
        <Text size="xs" tone="secondary" className="break-all">{mapping.account_identifier}</Text>
        <Text size="xs" tone="secondary" className="break-words">{walletName} · {categoryName}</Text>
      </div>
      <IconButton label={`Xóa mapping ${mapping.source_application}`} variant="bare" onClick={() => onDelete(mapping)}>
        <Trash2 size={18} />
      </IconButton>
    </div>
  );
}

export function BankImportMappingCreateForm({
  draft,
  wallets,
  categories,
  saving,
  error,
  onChange,
  onSubmit,
  onCancel,
}: {
  draft: BankMappingDraft;
  wallets: Wallet[];
  categories: Category[];
  saving: boolean;
  error: string;
  onChange: (draft: BankMappingDraft) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const walletOptions = wallets.filter(wallet => wallet.type !== "credit");
  const activeCategories = categories.filter(category => category.is_active !== false);
  const maskedInput = isMaskedBankAccountIdentifier(draft.accountIdentifier);
  return (
    <form
      className="space-y-3"
      onSubmit={event => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <FormField label="Ứng dụng ngân hàng">
        <BaseTextInput
          aria-label="Ứng dụng ngân hàng"
          value={draft.sourceApplication}
          placeholder="Ví dụ: Techcombank"
          disabled={saving}
          onChange={event => onChange({ ...draft, sourceApplication: event.target.value })}
        />
      </FormField>
      <FormField label="Số tài khoản đầy đủ">
        <BaseTextInput
          aria-label="Số tài khoản đầy đủ"
          value={draft.accountIdentifier}
          placeholder="Nhập số đầy đủ, không dùng giá trị đã che"
          autoComplete="off"
          spellCheck={false}
          disabled={saving}
          onChange={event => onChange({ ...draft, accountIdentifier: event.target.value })}
        />
      </FormField>
      <Text size="xs" tone={maskedInput ? "danger" : "secondary"}>
        {maskedInput
          ? "Không dùng giá trị đã che làm số tài khoản. Nhập số đầy đủ."
          : "Số đầy đủ chỉ dùng để tạo mapping và không được giữ lại sau khi lưu."}
      </Text>
      <FormField label="Ví">
        <BaseSelect
          aria-label="Ví cho mapping"
          value={draft.walletID}
          disabled={saving}
          onChange={event => onChange({ ...draft, walletID: event.target.value })}
        >
          <option value="">Chọn ví</option>
          {walletOptions.map(wallet => <option key={wallet.id} value={wallet.id}>{wallet.name}</option>)}
        </BaseSelect>
      </FormField>
      <FormField label="Danh mục">
        <BaseSelect
          aria-label="Danh mục cho mapping"
          value={draft.categoryID}
          disabled={saving}
          onChange={event => onChange({ ...draft, categoryID: event.target.value })}
        >
          <option value="">Chọn danh mục</option>
          {activeCategories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
        </BaseSelect>
      </FormField>
      <FormField label="Chế độ">
        <BaseSelect
          aria-label="Chế độ mapping"
          value={draft.mode}
          disabled={saving}
          onChange={event => onChange({ ...draft, mode: event.target.value })}
        >
          <option value="review">Duyệt trước</option>
          <option value="automatic">Tự động (khi máy chủ cho phép)</option>
        </BaseSelect>
      </FormField>
      {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      <div className="flex justify-end gap-2">
        <BaseButton variant="ghost" onClick={onCancel} disabled={saving}>Hủy</BaseButton>
        <BaseButton type="submit" loading={saving}>Lưu mapping</BaseButton>
      </div>
    </form>
  );
}

export function BankImportMappingDeleteDialog({
  mapping,
  deleting,
  error = "",
  onCancel,
  onConfirm,
}: {
  mapping: BankNotificationMapping;
  deleting: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <BaseModal label="Xóa mapping" onClose={onCancel}>
      <Heading as="h2" size="section">Xóa mapping?</Heading>
      <Text tone="secondary" className="mt-2">
        Mapping {mapping.source_application} ({mapping.account_identifier}) sẽ không còn dùng cho nhập tự động. Sổ giao dịch không thay đổi.
      </Text>
      {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      <div className="mt-4 flex justify-end gap-2">
        <BaseButton variant="ghost" onClick={onCancel} disabled={deleting}>Hủy</BaseButton>
        <BaseButton variant="danger" loading={deleting} onClick={onConfirm}>Xóa</BaseButton>
      </div>
    </BaseModal>
  );
}
