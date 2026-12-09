import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BedDouble, Car, MapPin, Mountain, Palmtree, Plane, Ship, Tent, Utensils, type LucideIcon } from "lucide-react";
import { BaseButton } from "../atoms/BaseButton";
import { BaseSelect, BaseTextInput, FormField } from "../atoms/FormField";
import { BaseBottomSheet } from "../molecules/BaseBottomSheet";
import { ScreenHeader } from "../molecules/ScreenHeader";
import { Divider } from "../atoms/Divider";
import { IconBadge } from "../atoms/IconBadge";
import { StatusBadge } from "../atoms/StatusBadge";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { categoryPresentationFor } from "../atoms/categoryPresentation";
import { UI_TEXT } from "../../ui/content";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { dateKeyAt, formatAccountDateTime } from "../../services/accountTime";
import { readSession } from "../../services/auth";
import { ApiError } from "../../services/api";
import { fetchCategories, type Category } from "../../services/categories";
import { fetchWallets, type Wallet } from "../../services/wallets";
import type { Transaction } from "../../services/transactions";
import { formatVND } from "../utils/format";
import {
  TRAVEL_ICON_METADATA,
  buildTravelEventCreateBody,
  createTravelEvent,
  buildTravelEventUpdateBody,
  completeTravelEvent,
  deleteTravelEvent,
  fetchTravelEventLedger,
  fetchTravelEvents,
  groupTravelEvents,
  newTravelEventID,
  ownedTravelEvents,
  reopenTravelEvent,
  setTravelEventActive,
  updateTravelEvent,
  type TravelEvent,
  type TravelEventDraft,
  type TravelLedger,
} from "../../services/travel";

/**
 * Web port of the native Travel Mode screen. Page contract:
 * docs/design/pages/travel/README.md. The panel groups trips exactly like the
 * native `TravelEventSelectionPolicy`, PATCHes with the server's field
 * semantics (unchanged fields omitted, clears as ""), keeps a frozen client
 * UUID across create retries, and fences every mutation against owner
 * switches and same-owner re-logins. Travel writes are online-only: failures
 * explain the network and never promise a sync.
 */

const TRAVEL_ICONS: Record<string, LucideIcon> = {
  airplane: Plane,
  car: Car,
  beach: Palmtree,
  mountain: Mountain,
  camping: Tent,
  hotel: BedDouble,
  food: Utensils,
  ferry: Ship,
};

/** An unknown stored icon renders the default marker without rewriting the key. */
function travelIconFor(key?: string | null): LucideIcon {
  return (key ? TRAVEL_ICONS[key] : undefined) ?? MapPin;
}

const EDITOR_NETWORK_COPY = "Cần kết nối mạng để lưu chuyến. Dữ liệu nhập vẫn được giữ; hãy thử lại khi có mạng.";

function saveErrorCopy(error: unknown): string {
  if (error instanceof ApiError && (error.code === "NETWORK" || error.status === 0)) return EDITOR_NETWORK_COPY;
  if (error instanceof ApiError && error.code === "UNAUTHORIZED") return "Phiên đăng nhập không còn hợp lệ. Hãy đăng nhập lại rồi thử lại.";
  return error instanceof Error && error.message ? error.message : "Không lưu được chuyến.";
}

function mutationErrorCopy(error: unknown, fallback: string): string {
  if (error instanceof ApiError && (error.code === "NETWORK" || error.status === 0)) return `${fallback} Cần kết nối mạng.`;
  if (error instanceof ApiError && error.code === "UNAUTHORIZED") return "Phiên đăng nhập không còn hợp lệ. Hãy đăng nhập lại rồi thử lại.";
  return error instanceof Error && error.message ? error.message : fallback;
}

function initialCreateDraft(): TravelEventDraft {
  return { name: "", context: "", iconKey: "", walletScope: "", startsOn: "", endsOn: "" };
}

function initialEditDraft(event: TravelEvent): TravelEventDraft {
  return {
    name: event.name,
    context: event.context ?? "",
    iconKey: event.icon_key ?? "",
    walletScope: event.wallet_id ?? "",
    startsOn: event.starts_on ?? "",
    endsOn: event.ends_on ?? "",
  };
}

function dateRangeLabel(event: TravelEvent): string {
  if (event.starts_on && event.ends_on) return `${event.starts_on} → ${event.ends_on}`;
  if (event.starts_on) return `Từ ${event.starts_on}`;
  if (event.ends_on) return `Đến ${event.ends_on}`;
  return "Không giới hạn ngày";
}

function dayLabel(dateKey: string): string {
  const [year, month, day] = dateKey.split("-");
  return `${day}/${month}/${year}`;
}

/**
 * Fence for one mutation: the owner prop, the mutation session, and the
 * client-only `sessionInstanceID` of the login that started it. A completion
 * from an owner switch or a same-owner re-login is dropped before it can touch
 * state, trigger a reload or drive `onChanged`.
 */
type MutationFence = { ownerID: string; session: number; sessionInstanceID: string; token: string };

/** Create retry identity: once submitted, its UUID stays frozen even if the draft is edited. */
type CreateIntentState = { id: string; draftBody: string; ui: TravelEventDraft };

const CREATE_BODY_PLACEHOLDER_ID = "00000000-0000-0000-0000-000000000000";

export function TravelModePanel({ ownerID, masked = false, refreshKey = 0, onChanged }: { ownerID: string; masked?: boolean; refreshKey?: number; onChanged?: () => void }) {
  const timezone = useAccountTimezone();
  const [events, setEvents] = useState<TravelEvent[]>([]);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [mutationError, setMutationError] = useState("");
  const [busyID, setBusyID] = useState("");
  const [view, setView] = useState<"list" | "detail">("list");
  const [detailID, setDetailID] = useState("");
  const [ledger, setLedger] = useState<TravelLedger | null>(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerError, setLedgerError] = useState("");
  const [editor, setEditor] = useState<{ mode: "create" | "edit"; event: TravelEvent | null } | null>(null);
  const [draft, setDraft] = useState<TravelEventDraft>(initialCreateDraft);
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState("");
  const [createIntent, setCreateIntent] = useState<CreateIntentState | null>(null);
  // The owner that painted rows, dialogs and async state belong to. It only
  // advances with its data, so the first render after a prop-only owner change
  // cannot show the previous owner's data.
  const [stateOwner, setStateOwner] = useState(ownerID);

  const generationRef = useRef(0);
  const ledgerGenerationRef = useRef(0);
  const ownerRef = useRef(ownerID);
  const currentOwnerRef = useRef(ownerID);
  currentOwnerRef.current = ownerID;
  const mutationSessionRef = useRef(0);

  const captureFence = useCallback((): MutationFence => {
    const session = readSession();
    return {
      ownerID: currentOwnerRef.current,
      session: mutationSessionRef.current,
      sessionInstanceID: session?.sessionInstanceID ?? "",
      token: session?.token ?? "",
    };
  }, []);

  const fenceIsCurrent = useCallback((fence: MutationFence): boolean => {
    if (!fence.ownerID || !fence.sessionInstanceID || !fence.token) return false;
    if (currentOwnerRef.current !== fence.ownerID) return false;
    if (mutationSessionRef.current !== fence.session) return false;
    return readSession()?.sessionInstanceID === fence.sessionInstanceID;
  }, []);

  const load = useCallback(async () => {
    const generation = ++generationRef.current;
    const loadOwner = currentOwnerRef.current;
    const sessionInstanceID = readSession()?.sessionInstanceID;
    setLoading(true);
    const [eventsResult, walletsResult, categoriesResult] = await Promise.allSettled([fetchTravelEvents(readSession()?.token ?? ""), fetchWallets(), fetchCategories()]);
    if (generationRef.current !== generation || currentOwnerRef.current !== loadOwner || readSession()?.sessionInstanceID !== sessionInstanceID) return;
    if (eventsResult.status === "fulfilled") setEvents(ownedTravelEvents(eventsResult.value, loadOwner));
    if (walletsResult.status === "fulfilled") setWallets(walletsResult.value);
    if (categoriesResult.status === "fulfilled") setCategories(categoriesResult.value);
    setListError(eventsResult.status === "rejected" ? "Không tải được danh sách chuyến." : "");
    setStateOwner(loadOwner);
    setLoading(false);
  }, []);

  // Unmount/logout invalidates every pending mutation completion.
  useEffect(() => () => { mutationSessionRef.current += 1; }, []);

  useEffect(() => {
    const ownerChanged = ownerRef.current !== ownerID;
    ownerRef.current = ownerID;
    if (ownerChanged) {
      // Reset every view, draft, dialog and mutation lock so no
      // previous-owner row can repaint and no old completion can touch the
      // new owner.
      mutationSessionRef.current += 1;
      setEvents([]);
      setWallets([]);
      setCategories([]);
      setListError("");
      setMutationError("");
      setView("list");
      setDetailID("");
      setLedger(null);
      setLedgerError("");
      setLedgerLoading(false);
      setEditor(null);
      setEditorError("");
      setCreateIntent(null);
      setSaving(false);
      setBusyID("");
      setLoading(true);
    }
    void load();
  }, [ownerID, refreshKey, load]);

  const loadLedger = useCallback(async (id: string) => {
    const generation = ++ledgerGenerationRef.current;
    const loadOwner = currentOwnerRef.current;
    const session = readSession();
    const token = session?.token ?? "";
    const sessionInstanceID = session?.sessionInstanceID;
    setLedgerLoading(true);
    try {
      const value = await fetchTravelEventLedger(id, token);
      if (ledgerGenerationRef.current !== generation || currentOwnerRef.current !== loadOwner || readSession()?.sessionInstanceID !== sessionInstanceID) return;
      if (value.event.owner_id !== loadOwner || value.transactions.some(row => row.owner_id !== loadOwner)) throw new Error("Trip ledger owner mismatch");
      setLedger(value);
      setLedgerError("");
    } catch {
      if (ledgerGenerationRef.current !== generation || currentOwnerRef.current !== loadOwner || readSession()?.sessionInstanceID !== sessionInstanceID) return;
      setLedger(null);
      setLedgerError("Không tải được giao dịch của chuyến.");
    } finally {
      if (ledgerGenerationRef.current === generation && currentOwnerRef.current === loadOwner && readSession()?.sessionInstanceID === sessionInstanceID) setLedgerLoading(false);
    }
  }, []);

  const stateIsCurrent = stateOwner === ownerID;
  const groups = stateIsCurrent ? groupTravelEvents(events) : { active: [] as TravelEvent[], ended: [] as TravelEvent[], completed: [] as TravelEvent[] };
  const activeCount = groups.active.length;
  const detailEvent = stateIsCurrent ? events.find(event => event.id === detailID) ?? null : null;
  const showLoading = !stateIsCurrent || (loading && events.length === 0);
  const money = useCallback((value: number) => (masked ? UI_TEXT.maskedAmount : formatVND(value)), [masked]);
  const walletNameFor = useCallback((walletID?: string | null) => (walletID ? wallets.find(wallet => wallet.id === walletID)?.name ?? "Ví đã xóa" : "Tất cả ví"), [wallets]);

  const mutationWithReload = useCallback(async (fence: MutationFence, action: () => Promise<unknown>) => {
    try {
      await action();
      if (!fenceIsCurrent(fence)) return;
      await load();
      if (!fenceIsCurrent(fence)) return;
      onChanged?.();
    } catch (error) {
      if (!fenceIsCurrent(fence)) return;
      setMutationError(mutationErrorCopy(error, "Không thực hiện được thao tác."));
    } finally {
      if (fenceIsCurrent(fence)) setBusyID("");
    }
  }, [fenceIsCurrent, load, onChanged]);

  const toggleActiveTrip = useCallback(async (event: TravelEvent) => {
    if (busyID) return;
    setBusyID(event.id);
    const fence = captureFence();
    await mutationWithReload(fence, () => setTravelEventActive(event.id, !event.active, fence.token));
  }, [busyID, captureFence, mutationWithReload]);

  const completeTrip = useCallback(async (event: TravelEvent) => {
    if (busyID || event.completed_at) return;
    setBusyID(event.id);
    const fence = captureFence();
    await mutationWithReload(fence, () => completeTravelEvent(event.id, fence.token));
  }, [busyID, captureFence, mutationWithReload]);

  const reopenTrip = useCallback(async (event: TravelEvent) => {
    if (busyID || !event.completed_at) return;
    setBusyID(event.id);
    const fence = captureFence();
    await mutationWithReload(fence, () => reopenTravelEvent(event.id, fence.token));
  }, [busyID, captureFence, mutationWithReload]);

  const removeTrip = useCallback(async (event: TravelEvent) => {
    if (busyID) return;
    if (!window.confirm(`Xóa chuyến “${event.name}”? Giao dịch vẫn giữ nguyên, chỉ gỡ liên kết chuyến.`)) return;
    setBusyID(event.id);
    const fence = captureFence();
    await mutationWithReload(fence, () => deleteTravelEvent(event.id, fence.token));
  }, [busyID, captureFence, mutationWithReload]);

  const beginCreate = useCallback(() => {
    // A failed create keeps its frozen client UUID and draft until
    // confirmed success or an owner switch.
    setEditor({ mode: "create", event: null });
    setDraft(createIntent ? createIntent.ui : initialCreateDraft());
    setEditorError("");
  }, [createIntent]);

  const beginEdit = useCallback((event: TravelEvent) => {
    setEditor({ mode: "edit", event });
    setDraft(initialEditDraft(event));
    setEditorError("");
  }, []);

  const closeEditor = useCallback(() => {
    if (saving) return;
    setEditor(null);
    setEditorError("");
  }, [saving]);

  const saveEditor = useCallback(async () => {
    if (!editor || saving) return;
    const name = draft.name.trim();
    if (!name) {
      setEditorError("Tên chuyến là bắt buộc.");
      return;
    }
    if (draft.startsOn && draft.endsOn && draft.endsOn < draft.startsOn) {
      setEditorError("Ngày kết thúc không được trước ngày bắt đầu.");
      return;
    }
    const mode = editor.mode;
    const target = editor.event;
    const fence = captureFence();
    setSaving(true);
    try {
      if (mode === "create") {
        const draftBody = JSON.stringify(buildTravelEventCreateBody(draft, CREATE_BODY_PLACEHOLDER_ID));
        // A changed replay may return 409 if the first POST landed. Keeping
        // its ID prevents a second trip after a lost success response.
        const intent = createIntent ? { ...createIntent, draftBody, ui: draft } : { id: newTravelEventID(), draftBody, ui: draft };
        setCreateIntent(intent);
        await createTravelEvent(buildTravelEventCreateBody(draft, intent.id), fence.token);
      } else if (target) {
        await updateTravelEvent(target.id, buildTravelEventUpdateBody(target, draft), fence.token);
      } else {
        return;
      }
      if (!fenceIsCurrent(fence)) return;
      setEditor(null);
      setEditorError("");
      if (mode === "create") setCreateIntent(null);
      await load();
      if (!fenceIsCurrent(fence)) return;
      onChanged?.();
    } catch (error) {
      if (!fenceIsCurrent(fence)) return;
      setEditorError(saveErrorCopy(error));
    } finally {
      if (fenceIsCurrent(fence)) setSaving(false);
    }
  }, [editor, saving, draft, captureFence, createIntent, fenceIsCurrent, load, onChanged]);

  const openDetail = useCallback((id: string) => {
    setView("detail");
    setDetailID(id);
    setLedger(null);
    setLedgerError("");
    setMutationError("");
    void loadLedger(id);
  }, [loadLedger]);

  const backToList = useCallback(() => {
    setView("list");
    setDetailID("");
    setLedger(null);
    setLedgerError("");
    setMutationError("");
  }, []);

  if (!stateIsCurrent) {
    return <section aria-label="Travel Mode" className="space-y-3"><StatusMessage>Đang tải chuyến…</StatusMessage></section>;
  }

  return (
    <section aria-label="Travel Mode" className="space-y-3">
      <ScreenHeader
        title="Travel Mode"
        subtitle="Gắn giao dịch thu/chi vào một chuyến để xem bối cảnh. Chuyến không phải là ví và không đổi số dư."
        action={<div className="flex items-center gap-2"><BaseButton variant="chip" size="sm" onClick={() => void load()}>Làm mới</BaseButton><BaseButton variant="chip" size="sm" onClick={beginCreate}>Thêm</BaseButton></div>}
      />
      {view === "detail" && detailEvent ? (
        <TravelTripDetail
          event={detailEvent}
          ledger={ledger}
          ledgerLoading={ledgerLoading}
          ledgerError={ledgerError}
          mutationError={mutationError}
          busy={busyID === detailEvent.id}
          timezone={timezone}
          categories={categories}
          walletNameFor={walletNameFor}
          money={money}
          onBack={backToList}
          onToggle={() => void toggleActiveTrip(detailEvent)}
          onComplete={() => void completeTrip(detailEvent)}
          onReopen={() => void reopenTrip(detailEvent)}
        />
      ) : (
        <>
          {activeCount > 0 ? (
            <StatusMessage>Đang bật {activeCount} chuyến. Giao dịch mới chỉ tự gắn khi đúng một chuyến phù hợp với ví.</StatusMessage>
          ) : (
            <StatusMessage variant="plain">Chưa bật chuyến nào. Bật một chuyến để gắn bối cảnh cho giao dịch thu/chi mới.</StatusMessage>
          )}
          {listError && events.length > 0 ? <StatusMessage tone="danger">{listError}</StatusMessage> : null}
          {mutationError ? <StatusMessage tone="danger">{mutationError}</StatusMessage> : null}
          {showLoading ? (
            <StatusMessage>Đang tải chuyến…</StatusMessage>
          ) : events.length === 0 ? (
            listError ? (
              <div className="space-y-3">
                <StatusMessage tone="danger">{listError}</StatusMessage>
                <BaseButton variant="ghost" onClick={() => void load()}>Thử lại</BaseButton>
              </div>
            ) : (
              <StatusMessage variant="plain">Chưa có chuyến. Tạo chuyến đầu tiên để bắt đầu theo dõi.</StatusMessage>
            )
          ) : (
            <div className="space-y-4">
              <TravelGroupSection group="active" heading="ĐANG ÁP DỤNG" rows={groups.active} timezone={timezone} walletNameFor={walletNameFor} money={money} busyID={busyID} onToggle={toggleActiveTrip} onEdit={beginEdit} onOpenDetail={openDetail} onRemove={removeTrip} />
              <TravelGroupSection group="ended" heading="ĐÃ KẾT THÚC" rows={groups.ended} timezone={timezone} walletNameFor={walletNameFor} money={money} busyID={busyID} onToggle={toggleActiveTrip} onEdit={beginEdit} onOpenDetail={openDetail} onRemove={removeTrip} />
              <TravelGroupSection group="completed" heading="ĐÃ HOÀN TẤT" rows={groups.completed} timezone={timezone} walletNameFor={walletNameFor} money={money} busyID={busyID} onToggle={toggleActiveTrip} onEdit={beginEdit} onOpenDetail={openDetail} onRemove={removeTrip} />
            </div>
          )}
        </>
      )}
      {editor ? (
        <TravelEventEditor
          mode={editor.mode}
          draft={draft}
          wallets={wallets}
          saving={saving}
          error={editorError}
          onDraftChange={setDraft}
          onClose={closeEditor}
          onSave={() => void saveEditor()}
        />
      ) : null}
    </section>
  );
}

function TravelGroupSection({ group, heading, rows, timezone, walletNameFor, money, busyID, onToggle, onEdit, onOpenDetail, onRemove }: {
  group: string;
  heading: string;
  rows: TravelEvent[];
  timezone: string;
  walletNameFor: (walletID?: string | null) => string;
  money: (value: number) => string;
  busyID: string;
  onToggle: (event: TravelEvent) => void;
  onEdit: (event: TravelEvent) => void;
  onOpenDetail: (id: string) => void;
  onRemove: (event: TravelEvent) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <div data-group={group}>
      <Text size="xs" weight="bold" tone="secondary" className="mb-2">{heading}</Text>
      <SurfaceCard padding="none">
        {rows.map((event, index) => (
          <Fragment key={event.id}>
            {index > 0 ? <Divider /> : null}
            <TravelEventRow event={event} busy={busyID === event.id} onToggle={onToggle} onEdit={onEdit} onOpenDetail={onOpenDetail} onRemove={onRemove} walletNameFor={walletNameFor} money={money} />
          </Fragment>
        ))}
      </SurfaceCard>
    </div>
  );
}

function TravelEventRow({ event, busy, onToggle, onEdit, onOpenDetail, onRemove, walletNameFor, money }: {
  event: TravelEvent;
  busy: boolean;
  onToggle: (event: TravelEvent) => void;
  onEdit: (event: TravelEvent) => void;
  onOpenDetail: (id: string) => void;
  onRemove: (event: TravelEvent) => void;
  walletNameFor: (walletID?: string | null) => string;
  money: (value: number) => string;
}) {
  const completed = Boolean(event.completed_at);
  const count = event.transaction_count ?? 0;
  return (
    <div data-trip-id={event.id} className="space-y-3 p-4">
      <div className="flex items-start gap-3">
        <IconBadge icon={travelIconFor(event.icon_key)} tone={completed || !event.active ? "neutral" : "brand"} />
        <div className="min-w-0 flex-1">
          <Text weight="semibold" className="truncate">{event.name}</Text>
          <Text size="xs" tone="secondary">{dateRangeLabel(event)}</Text>
          <Text size="xs" tone="secondary">{walletNameFor(event.wallet_id)}</Text>
          {event.context ? <Text size="xs" tone="secondary" className="truncate">{event.context}</Text> : null}
        </div>
        <StatusBadge label={completed ? "Đã hoàn tất" : event.active ? "Đang bật" : "Đã tắt"} tone={completed ? "success" : event.active ? "success" : "muted"} />
      </div>
      <Text size="xs" tone="secondary">{count > 0 ? `Đã chi ${money(event.spent_total ?? 0)} · ${count} giao dịch` : "Chưa có giao dịch"}</Text>
      <div className="flex flex-wrap gap-2">
        {completed ? null : <BaseButton variant={event.active ? "chip" : "secondary"} size="sm" loading={busy} disabled={busy} onClick={() => onToggle(event)}>{event.active ? "Tắt" : "Bật"}</BaseButton>}
        <BaseButton variant="ghost" size="sm" disabled={busy} onClick={() => onEdit(event)}>Sửa</BaseButton>
        <BaseButton variant="ghost" size="sm" disabled={busy} onClick={() => onOpenDetail(event.id)}>Chi tiết</BaseButton>
        <BaseButton variant="ghost" size="sm" disabled={busy} onClick={() => onRemove(event)}>Xóa</BaseButton>
      </div>
    </div>
  );
}

function TravelTripDetail({ event, ledger, ledgerLoading, ledgerError, mutationError, busy, timezone, categories, walletNameFor, money, onBack, onToggle, onComplete, onReopen }: {
  event: TravelEvent;
  ledger: TravelLedger | null;
  ledgerLoading: boolean;
  ledgerError: string;
  mutationError: string;
  busy: boolean;
  timezone: string;
  categories: Category[];
  walletNameFor: (walletID?: string | null) => string;
  money: (value: number) => string;
  onBack: () => void;
  onToggle: () => void;
  onComplete: () => void;
  onReopen: () => void;
}) {
  const completed = Boolean(event.completed_at);
  const transactions = ledger?.transactions ?? [];
  const dayGroups = useMemo(() => {
    const byKey = new Map<string, Transaction[]>();
    for (const transaction of transactions) {
      const key = dateKeyAt(transaction.occurred_at, timezone);
      if (!key) continue;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key)?.push(transaction);
    }
    return [...byKey.entries()].map(([key, rows]) => ({ key, rows }));
  }, [transactions, timezone]);
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <BaseButton variant="chip" size="sm" onClick={onBack}>Quay lại</BaseButton>
        <StatusBadge label={completed ? "Đã hoàn tất" : event.active ? "Đang bật" : "Đã tắt"} tone={completed || event.active ? "success" : "muted"} />
      </div>
      <SurfaceCard padding="md">
        <div className="flex items-start gap-3">
          <IconBadge icon={travelIconFor(event.icon_key)} tone={completed || !event.active ? "neutral" : "brand"} />
          <div className="min-w-0 flex-1">
            <Text weight="bold" className="truncate">{event.name}</Text>
            <Text size="xs" tone="secondary">{dateRangeLabel(event)}</Text>
            <Text size="xs" tone="secondary">{walletNameFor(event.wallet_id)}</Text>
            {event.context ? <Text size="xs" tone="secondary" className="truncate">{event.context}</Text> : null}
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <div><Text size="xs" tone="secondary">Đã chi</Text><Text numeric weight="bold" tone="danger">{money(ledger?.expense_total ?? 0)}</Text></div>
          <div><Text size="xs" tone="secondary">Đã thu</Text><Text numeric weight="bold" tone="action">{money(ledger?.income_total ?? 0)}</Text></div>
        </div>
        <Text size="xs" tone="secondary" className="mt-1">{transactions.length} giao dịch</Text>
        <div className="mt-3 flex flex-wrap gap-2">
          {completed ? (
            <BaseButton variant="secondary" size="sm" loading={busy} disabled={busy} onClick={onReopen}>Mở lại</BaseButton>
          ) : (
            <>
              <BaseButton variant="secondary" size="sm" loading={busy} disabled={busy} onClick={onComplete}>Đánh dấu hoàn tất</BaseButton>
              <BaseButton variant="chip" size="sm" disabled={busy} onClick={onToggle}>{event.active ? "Tắt" : "Bật"}</BaseButton>
            </>
          )}
        </div>
      </SurfaceCard>
      {mutationError ? <StatusMessage tone="danger">{mutationError}</StatusMessage> : null}
      {ledgerLoading ? (
        <StatusMessage>Đang tải giao dịch…</StatusMessage>
      ) : ledgerError ? (
        <StatusMessage tone="danger">{ledgerError}</StatusMessage>
      ) : ledger === null ? null : transactions.length === 0 ? (
        <StatusMessage variant="plain">Chưa có giao dịch nào gắn với chuyến này.</StatusMessage>
      ) : (
        <SurfaceCard padding="none">
          {dayGroups.map((day, dayIndex) => (
            <Fragment key={day.key}>
              {dayIndex > 0 ? <Divider /> : null}
              <div className="space-y-3 p-4">
                <Text size="xs" weight="bold" tone="secondary">{dayLabel(day.key)}</Text>
                {day.rows.map(transaction => (
                  <TravelLedgerRow key={transaction.id} transaction={transaction} category={categories.find(item => item.id === transaction.category_id) ?? null} walletName={walletNameFor(transaction.wallet_id)} timezone={timezone} money={money} />
                ))}
              </div>
            </Fragment>
          ))}
        </SurfaceCard>
      )}
    </div>
  );
}

function TravelLedgerRow({ transaction, category, walletName, timezone, money }: {
  transaction: Transaction;
  category: Category | null;
  walletName: string;
  timezone: string;
  money: (value: number) => string;
}) {
  const presentation = categoryPresentationFor(category?.system_key ?? category?.icon_key ?? "");
  return (
    <div className="flex items-center gap-3">
      <IconBadge icon={presentation.icon} tone={presentation.tone} shape="circle" size="sm" />
      <div className="min-w-0 flex-1">
        <Text size="sm" weight="medium" className="truncate">{category?.name ?? "Giao dịch"}</Text>
        <Text size="xs" tone="secondary" className="truncate">{walletName}{transaction.note ? ` · ${transaction.note}` : ""}</Text>
      </div>
      <div className="text-right">
        <Text numeric size="sm" weight="bold" tone={transaction.type === "income" ? "action" : "danger"}>{money(transaction.amount)}</Text>
        <Text size="xs" tone="secondary">{formatAccountDateTime(transaction.occurred_at, timezone)}</Text>
      </div>
    </div>
  );
}

function TravelEventEditor({ mode, draft, wallets, saving, error, onDraftChange, onClose, onSave }: {
  mode: "create" | "edit";
  draft: TravelEventDraft;
  wallets: Wallet[];
  saving: boolean;
  error: string;
  onDraftChange: (next: TravelEventDraft) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  return (
    <BaseBottomSheet
      presentation="form"
      title={mode === "create" ? "Thêm chuyến" : "Sửa chuyến"}
      closeLabel="Hủy"
      closingDisabled={saving}
      onClose={onClose}
      footer={<BaseButton className="w-full" size="lg" loading={saving} disabled={saving} onClick={onSave}>Lưu chuyến</BaseButton>}
    >
      <div className="space-y-3">
        <StatusMessage variant="plain">Chỉ giao dịch thu/chi tạo mới mới tự nhận chuyến đang bật. Giao dịch recurring, chuyển ví và điều chỉnh không tự gắn.</StatusMessage>
        {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
        <SurfaceCard tone="form" padding="md">
          <FormField label="Tên chuyến">
            <BaseTextInput aria-label="Tên chuyến" value={draft.name} disabled={saving} onChange={change => onDraftChange({ ...draft, name: change.target.value })} />
          </FormField>
          <Divider />
          <FormField label="Bối cảnh (tùy chọn)">
            <BaseTextInput variant="inline" aria-label="Bối cảnh" value={draft.context} disabled={saving} onChange={change => onDraftChange({ ...draft, context: change.target.value })} />
          </FormField>
          <Divider />
          <FormField label="Biểu tượng">
            <BaseSelect aria-label="Biểu tượng chuyến" value={draft.iconKey} disabled={saving} onChange={change => onDraftChange({ ...draft, iconKey: change.target.value })}>
              <option value="">Mặc định</option>
              {TRAVEL_ICON_METADATA.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
            </BaseSelect>
          </FormField>
          <Divider />
          <FormField label="Phạm vi ví">
            <BaseSelect aria-label="Phạm vi ví" value={draft.walletScope} disabled={saving} onChange={change => onDraftChange({ ...draft, walletScope: change.target.value })}>
              <option value="">Tất cả ví</option>
              {wallets.map(wallet => <option key={wallet.id} value={wallet.id}>{wallet.name}</option>)}
            </BaseSelect>
          </FormField>
          <Divider />
          <div className="grid grid-cols-2 gap-3">
            <FormField label="Bắt đầu">
              <BaseTextInput type="date" aria-label="Ngày bắt đầu" value={draft.startsOn} disabled={saving} onChange={change => onDraftChange({ ...draft, startsOn: change.target.value })} />
            </FormField>
            <FormField label="Kết thúc">
              <BaseTextInput type="date" aria-label="Ngày kết thúc" value={draft.endsOn} disabled={saving} onChange={change => onDraftChange({ ...draft, endsOn: change.target.value })} />
            </FormField>
          </div>
        </SurfaceCard>
      </div>
    </BaseBottomSheet>
  );
}
