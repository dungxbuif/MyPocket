import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, ImagePlus, Trash2 } from "lucide-react";

import { BaseButton } from "../atoms/BaseButton";
import { BaseSelect, FormField } from "../atoms/FormField";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { TransactionFields, type TransactionFormState } from "../molecules/TransactionFields";
import { TransferFields, type TransferFormState } from "../molecules/TransferFields";
import { BaseBottomSheet } from "../molecules/BaseBottomSheet";
import { readSession } from "../../services/auth";
import { fetchCategories, type Category } from "../../services/categories";
import { fetchWallets, type Wallet } from "../../services/wallets";
import { applyTransactionTravelLink, buildTransactionTravelLinkIntent, fetchTravelEvents, ownedTravelEvents, TransactionTravelLinkError, walletApplicableTravelEvents, type TransactionTravelLinkIntent, type TravelEvent } from "../../services/travel";
import { instantFromLocalDateTime, localDateTimeAt } from "../../services/accountTime";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { fetchJarMonth, type JarMonthSummary } from "../../services/jars";
import { isMonthKey, jarAssignmentNeedsSelection } from "../../services/monthJarLogic";
import { openQuickAddReadCache, type QuickAddReadCache } from "../../services/quickAddReadCache";
import { deriveClientTransactionRowId } from "../../services/clientTransactionId";
import { isProvablyUnsentCreate } from "../../services/offlineOutbox";
import {
  openQuickAddOfflineRuntime,
  QuickAddOfflineError,
  type QuickAddCreateOperation,
  type QuickAddMutationOperation,
  type QuickAddOfflineOperation,
  type QuickAddOfflineRuntime,
  type QuickAddQueueReceipt,
} from "../../services/quickAddOfflineRuntime";
import {
  activeApplicableTravelEvents,
  buildQuickAddTransactionBody,
  buildQuickAddTransactionDeleteBody,
  buildQuickAddTransactionUpdateBody,
  buildQuickAddTransferBody,
  buildTransactionDetailWrites,
  categoryAppliesToTransaction,
  classifyQuickAddCreateState,
  defaultTravelEventID,
  freshTransactionIdempotencyKey,
  nextTransactionCreateIntent,
  normalizeTransactionPeople,
  transactionDetailsDraftFromTransaction,
  transactionDetailsValidation,
  type QuickAddCreateCategory,
  type Transaction,
  type TransactionDetailWrites,
  type TransactionInput,
  type TransactionType,
  type TransferInput,
} from "../../services/transactions";
import { readTransactionDetailsCapability } from "../../services/syncCapabilities";
import { availabilityMessage, detectBrowserPushAvailability, fetchDailyReminderStatus, registerWebPushSubscription, rememberWebPushRegistration, REMINDER_COPY, requestNotificationPermission, serializePushSubscription, subscribeToWebPush } from "../../services/dailyReminder";

type EditorState = TransactionFormState;

const COPY = {
  addTitle: "Thêm giao dịch",
  editTitle: "Sửa giao dịch",
  close: "Đóng trình sửa giao dịch",
  expense: "Khoản chi",
  income: "Khoản thu",
  amount: "Số tiền (VND)",
  wallet: "Ví",
  category: "Nhóm",
  occurredAt: "Ngày và giờ",
  note: "Ghi chú",
  reports: "Tính vào báo cáo",
  save: "Lưu giao dịch",
  resync: "Thử đồng bộ lại",
  delete: "Xóa giao dịch",
  noWallet: "Bạn cần tạo ít nhất một ví trước khi thêm giao dịch.",
  loading: "Đang tải dữ liệu giao dịch...",
  loadError: "Không thể tải Ví và Nhóm. Vui lòng thử lại.",
  validationError: "Hãy chọn ví và nhập số tiền nguyên lớn hơn 0.",
  saveError: "Không thể lưu giao dịch. Dữ liệu bạn nhập vẫn được giữ lại.",
  deleteError: "Không thể xóa giao dịch. Vui lòng thử lại.",
  confirmDelete: "Xóa giao dịch này? Số dư ví và báo cáo sẽ được tính lại.",
  duplicateTitle: "Nhân bản giao dịch",
  duplicate: "Nhân bản",
  transfer: "Chuyển ví",
  transaction: "Giao dịch",
  lastKnownPrefix: "Đang hiển thị dữ liệu lưu gần nhất lúc ",
  lastKnownSuffix: ". Số dư có thể chưa cập nhật.",
  storageUnavailable: "Trình duyệt không thể lưu bản nháp an toàn. Hãy kiểm tra dung lượng bộ nhớ trình duyệt rồi thử lại.",
  travelUnknown: "Chưa có dữ liệu chuyến đi đã lưu. Hãy kết nối mạng để kiểm tra trước khi tạo giao dịch.",
  keyUnavailable: "Trình duyệt không thể tạo mã giao dịch an toàn. Hãy thử lại trên trình duyệt hỗ trợ bảo mật.",
  authChanged: "Phiên đăng nhập đã thay đổi. Vui lòng mở lại biểu mẫu bằng đúng tài khoản.",
  intentConflict: "Bản nháp đã thay đổi sau khi được xếp hàng. Hãy đóng biểu mẫu và kiểm tra lại sổ giao dịch.",
  queued: "Đã lưu trên thiết bị. Giao dịch đang chờ đồng bộ và chưa được máy chủ xác nhận. Nhấn “Thử đồng bộ lại” để gửi tiếp; lần gửi sau dùng cùng mã để tránh tạo khoản trùng.",
  queuedTransfer: "Đã lưu trên thiết bị. Chuyển ví đang chờ đồng bộ và chưa được máy chủ xác nhận. Nhấn “Thử đồng bộ lại” để gửi tiếp; lần gửi sau dùng cùng mã để tránh tạo cặp chuyển ví trùng.",
  blocked: "Đã lưu trên thiết bị nhưng phiên đăng nhập đã thay đổi. Đăng nhập lại đúng tài khoản để đồng bộ; giao dịch chưa được máy chủ xác nhận.",
  blockedTransfer: "Đã lưu trên thiết bị nhưng phiên đăng nhập đã thay đổi. Đăng nhập lại đúng tài khoản để đồng bộ; chuyển ví chưa được máy chủ xác nhận.",
  conflict: "Máy chủ báo xung đột nên giao dịch chưa được lưu. Hãy đóng biểu mẫu và kiểm tra lại sổ giao dịch.",
  conflictTransfer: "Máy chủ báo xung đột nên chuyển ví chưa được lưu. Hãy đóng biểu mẫu và kiểm tra lại sổ giao dịch.",
  rejected: "Máy chủ từ chối giao dịch nên chưa được lưu. Hãy kiểm tra thông tin rồi tạo lại.",
  rejectedTransfer: "Máy chủ từ chối chuyển ví nên chưa được lưu. Hãy kiểm tra thông tin rồi tạo lại.",
  versionUnavailable: "Không thể xác định phiên bản hiện tại của giao dịch trên máy chủ. Hãy tải lại sổ giao dịch khi có mạng rồi thử lại.",
  queuedUpdate: "Đã lưu thay đổi trên thiết bị. Giao dịch đang chờ đồng bộ và chưa được máy chủ xác nhận. Nhấn “Thử đồng bộ lại” để gửi tiếp bằng cùng mã.",
  queuedDelete: "Đã lưu yêu cầu xóa trên thiết bị. Giao dịch đang chờ đồng bộ và chưa được máy chủ xác nhận. Nhấn “Thử đồng bộ lại” để gửi tiếp bằng cùng mã.",
  blockedUpdate: "Đã lưu thay đổi trên thiết bị nhưng phiên đăng nhập đã thay đổi. Đăng nhập lại đúng tài khoản để đồng bộ; thay đổi chưa được máy chủ xác nhận.",
  blockedDelete: "Đã lưu yêu cầu xóa trên thiết bị nhưng phiên đăng nhập đã thay đổi. Đăng nhập lại đúng tài khoản để đồng bộ; giao dịch chưa được xóa trên máy chủ.",
  conflictUpdate: "Máy chủ báo giao dịch đã thay đổi ở nơi khác nên thay đổi chưa được lưu. Hãy tải lại sổ giao dịch để xem bản mới nhất trước khi sửa lại.",
  conflictDelete: "Máy chủ báo giao dịch đã thay đổi ở nơi khác nên chưa được xóa. Hãy tải lại sổ giao dịch để xem bản mới nhất trước khi xóa lại.",
  rejectedUpdate: "Máy chủ từ chối thay đổi nên giao dịch chưa được cập nhật. Hãy kiểm tra thông tin rồi sửa lại.",
  rejectedDelete: "Máy chủ từ chối yêu cầu xóa nên giao dịch chưa bị xóa. Hãy kiểm tra lại rồi thử lại.",
  targetBusy: "Giao dịch này đang có một thay đổi khác chờ đồng bộ. Hãy đợi thay đổi đó hoàn tất rồi thử lại.",
  travelLinkSection: "Chuyến đi",
  travelLinkSelect: "Chọn chuyến đi",
  travelLinkNone: "Không gắn chuyến",
  travelLinkApply: "Lưu liên kết chuyến",
  travelLinkRetry: "Thử gắn lại",
  travelLinkHint: "Gắn hoặc bỏ gắn chuyến là một thay đổi riêng: nó lưu ngay trên máy chủ, không xếp vào hàng chờ ngoại tuyến.",
  travelLinkDirty: "Biểu mẫu có thay đổi chưa lưu. Hãy Lưu giao dịch, hoặc đóng rồi mở lại trình sửa, trước khi gắn chuyến.",
  travelLinkAmbiguous: "Không rõ máy chủ đã nhận gắn chuyến chưa. Nhấn “Thử gắn lại” để gửi lại đúng mã đã dùng; sẽ không tạo bản trùng.",
  travelLinkConflict: "Không thể cập nhật liên kết chuyến vì giao dịch đã thay đổi ở nơi khác. Hãy đóng trình sửa, tải lại sổ giao dịch rồi mở lại trước khi thử.",
  travelLinkAuth: "Phiên đăng nhập đã thay đổi. Hãy đăng nhập lại rồi mở lại trình sửa.",
  travelLinkRejected: "Không thể cập nhật liên kết chuyến. Hãy kiểm tra lại rồi thử lại.",
  detailsUnsupported: "Máy chủ hiện chưa cho phép web sửa mục Với và Địa điểm. Giá trị hiện tại được giữ nguyên khi lưu.",
} as const;

function localDateTimeValue(value: Date, timezone: string): string {
  return localDateTimeAt(value, timezone);
}

function currentOwnerID(): string {
  try {
    return readSession()?.user.id ?? "";
  } catch {
    return "";
  }
}

function formatLastKnown(at: number): string {
  try {
    return new Date(at).toLocaleString("vi-VN", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function enqueueErrorMessage(error: unknown): string {
  if (error instanceof QuickAddOfflineError) {
    if (error.code === "auth_unavailable" || error.code === "session_changed") return COPY.authChanged;
    if (error.code === "intent_conflict") return COPY.intentConflict;
    if (error.code === "target_busy") return COPY.targetBusy;
    if (error.code === "storage_unavailable" || error.code === "closed") return COPY.storageUnavailable;
  }
  return COPY.saveError;
}

function initialState(transaction: Transaction | undefined, timezone: string, includeReminder = false): EditorState {
  if (!transaction) {
    return { type: "expense", amount: "", walletID: "", categoryID: "", jarID: "", occurredAt: localDateTimeValue(new Date(), timezone), note: "", includedInReports: true, travelEventID: "", people: "", location: "", remindAt: "" };
  }
  return {
    type: transaction.type === "income" || transaction.type === "expense" ? transaction.type : "expense",
    amount: String(transaction.amount),
    walletID: transaction.wallet_id,
    categoryID: transaction.category_id ?? "",
    jarID: transaction.jar_id ?? "",
    occurredAt: localDateTimeValue(new Date(transaction.occurred_at), timezone),
    note: transaction.note ?? "",
    includedInReports: transaction.included_in_reports,
    travelEventID: transaction.travel_event_id ?? "",
    // WEB-TRANSACTION-DETAILS-20261210: With/Địa điểm follow the edited row (or
    // a duplicated source) into the draft; `remind_at` follows an edited row
    // only and is never copied when duplicating.
    people: (transaction.with ?? []).join(", "),
    location: transaction.location_label ?? "",
    remindAt: includeReminder && transaction.remind_at ? localDateTimeValue(new Date(transaction.remind_at), timezone) : "",
  };
}

function initialTransferState(timezone: string): TransferFormState {
  return { sourceWalletID: "", destinationWalletID: "", amount: "", occurredAt: localDateTimeValue(new Date(), timezone), note: "" };
}

function queueMessage(operation: QuickAddOfflineOperation, category: QuickAddCreateCategory): string {
  const isDelete = operation === "transaction.delete";
  const isUpdate = operation === "transaction.update";
  if (category === "blocked") {
    if (isDelete) return COPY.blockedDelete;
    if (isUpdate) return COPY.blockedUpdate;
    return operation === "transfer.create" ? COPY.blockedTransfer : COPY.blocked;
  }
  if (category === "conflict") {
    if (isDelete) return COPY.conflictDelete;
    if (isUpdate) return COPY.conflictUpdate;
    return operation === "transfer.create" ? COPY.conflictTransfer : COPY.conflict;
  }
  if (category === "rejected") {
    if (isDelete) return COPY.rejectedDelete;
    if (isUpdate) return COPY.rejectedUpdate;
    return operation === "transfer.create" ? COPY.rejectedTransfer : COPY.rejected;
  }
  if (isDelete) return COPY.queuedDelete;
  if (isUpdate) return COPY.queuedUpdate;
  return operation === "transfer.create" ? COPY.queuedTransfer : COPY.queued;
}

export function QuickAddSheet({ onClose, onSaved, onQueueChanged, onAiEntry, onDuplicate, transaction, travelLinkEligible = false, offlineCreateRowID, duplicateFrom, initialWalletID, transferOnly = false }: { onClose: () => void; onSaved: () => void; onQueueChanged?: () => void; onAiEntry?: () => void; onDuplicate?: () => void; transaction?: Transaction; travelLinkEligible?: boolean; offlineCreateRowID?: string; duplicateFrom?: Transaction; initialWalletID?: string; transferOnly?: boolean }) {
  const timezone = useAccountTimezone();
  const [mode, setMode] = useState<"transaction" | "transfer">(transferOnly ? "transfer" : "transaction");
  const [state, setState] = useState(() => ({ ...initialState(transaction ?? duplicateFrom, timezone, Boolean(transaction)), walletID: transaction?.wallet_id ?? duplicateFrom?.wallet_id ?? initialWalletID ?? "" }));
  const [transferState, setTransferState] = useState(() => initialTransferState(timezone));
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [travelEvents, setTravelEvents] = useState<TravelEvent[]>([]);
  const [jarSummary, setJarSummary] = useState<JarMonthSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [dataFresh, setDataFresh] = useState(false);
  const [lastKnownAt, setLastKnownAt] = useState<number | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [travelKnown, setTravelKnown] = useState(false);
  const [queueCategory, setQueueCategory] = useState<QuickAddCreateCategory | null>(null);
  const [queueOperation, setQueueOperation] = useState<QuickAddOfflineOperation | null>(null);
  // WEB-TRANSACTION-DETAILS-20261210: the With/Địa điểm fields stay read-only
  // until a fresh authenticated capabilities read proves
  // `transaction_details_v1` for the owner that opened this sheet. Any missing,
  // malformed, stale or fenced answer keeps them read-only ("unproven").
  const [detailCapability, setDetailCapability] = useState<"unproven" | "editable" | "readonly">("unproven");
  const detailCapabilitySessionRef = useRef("");
  // WEB-TRANSACTION-REMINDER-20261210: `remind_at` is writable only when fresh
  // `transaction_reminders_v1`, operational server push, supported browser
  // Push API, and an active registered subscription are all proved for this
  // exact owner session.
  const [reminderCapability, setReminderCapability] = useState<"readonly" | "needs_registration" | "editable">("readonly");
  const [reminderNotice, setReminderNotice] = useState("");
  const [registeringReminder, setRegisteringReminder] = useState(false);
  const reminderVapidKeyRef = useRef("");
  // Creates, edits and deletes all carry a durable frozen identity below.
  const cacheRef = useRef<QuickAddReadCache | null>(null);
  const runtimeRef = useRef<QuickAddOfflineRuntime | null>(null);
  // The durable row this sheet queued, so a manual retry can verify exactly
  // that row instead of guessing from the whole owner queue.
  const queuedReceiptRef = useRef<QuickAddQueueReceipt | null>(null);
  const travelTouchedRef = useRef(false);
  // WEB-TRAVEL-MANUAL-LINK-20261210: the separate online-only link action for
  // an existing ordinary row. One attempt freezes its key and exact body until
  // the outcome resolves; the choice cannot change while an attempt is
  // unresolved, and only the parent panel may declare the row eligible.
  const [travelLinkChoice, setTravelLinkChoice] = useState<string>(() => transaction?.travel_event_id ?? "");
  const [travelLinkBusy, setTravelLinkBusy] = useState(false);
  const [travelLinkError, setTravelLinkError] = useState("");
  const [travelLinkAwaitingResolution, setTravelLinkAwaitingResolution] = useState(false);
  const travelLinkAttemptRef = useRef<TransactionTravelLinkIntent | null>(null);
  const travelLinkSessionRef = useRef(0);
  // Unmount invalidates any in-flight travel apply: a completion that lands
  // after the sheet closed (or after its session/owner changed) is dropped
  // before it can touch state, refresh the ledger or close anything.
  useEffect(() => () => { travelLinkSessionRef.current += 1; }, []);

  const transactionMonth = state.occurredAt.slice(0, 7);
  useEffect(() => {
    if (mode !== "transaction" || state.type !== "expense" || !isMonthKey(transactionMonth)) {
      setJarSummary(null);
      return;
    }
    let cancelled = false;
    fetchJarMonth(transactionMonth).then(value => { if (!cancelled) setJarSummary(value); }).catch(() => { if (!cancelled) setJarSummary(null); });
    return () => { cancelled = true; };
  }, [mode, state.type, transactionMonth]);

  useEffect(() => {
    const ownerID = currentOwnerID();
    if (!ownerID) {
      setError(COPY.authChanged);
      setLoading(false);
      return;
    }
    let cancelled = false;
    let paintedFromCache = false;
    const ownerChanged = () => currentOwnerID() !== ownerID;
    const abandon = () => {
      if (cancelled) return;
      const cache = cacheRef.current;
      cacheRef.current = null;
      cache?.close().catch(() => undefined);
      setStorageReady(false);
      setWallets([]);
      setCategories([]);
      setTravelEvents([]);
      setTravelKnown(false);
      setState(current => ({ ...current, walletID: "", categoryID: "", travelEventID: "" }));
      setDataFresh(false);
      setLastKnownAt(null);
      setLoading(false);
      setError(COPY.authChanged);
    };
    const paint = (nextWallets: Wallet[], nextCategories: Category[], nextEvents: TravelEvent[], fresh: boolean, snapshotAt: number | null) => {
      const ledgerWallets = nextWallets.filter((wallet) => wallet.type !== "credit");
      setWallets(ledgerWallets);
      setCategories(nextCategories);
      setTravelEvents(nextEvents);
      setState((current) => {
        const walletID = current.walletID || ledgerWallets[0]?.id || "";
        const walletType = ledgerWallets.find(wallet => wallet.id === walletID)?.type;
        const fallback = nextCategories.find(category => categoryAppliesToTransaction(category, current.type, walletID, walletType));
        const currentCategoryValid = current.categoryID && nextCategories.some(category => category.id === current.categoryID && categoryAppliesToTransaction(category, current.type, walletID, walletType));
        const categoryID = transaction
          ? current.categoryID || fallback?.id || ""
          : currentCategoryValid ? current.categoryID : (fallback?.id || "");
        let travelEventID = current.travelEventID ?? "";
        if (!transaction) {
          const applicable = activeApplicableTravelEvents(nextEvents, walletID);
          if (travelTouchedRef.current) {
            if (travelEventID && !applicable.some(event => event.id === travelEventID)) travelEventID = "";
          } else {
            travelEventID = defaultTravelEventID(nextEvents, walletID) ?? "";
          }
        }
        return { ...current, walletID, categoryID, travelEventID };
      });
      setTransferState((current) => ({ ...current, sourceWalletID: current.sourceWalletID || ledgerWallets[0]?.id || "", destinationWalletID: current.destinationWalletID || ledgerWallets.find(wallet => wallet.id !== (current.sourceWalletID || ledgerWallets[0]?.id))?.id || "" }));
      if (fresh) {
        setDataFresh(true);
        setLastKnownAt(null);
      } else {
        setDataFresh(false);
        if (snapshotAt !== null) setLastKnownAt(snapshotAt);
      }
    };

    (async () => {
      let cache: QuickAddReadCache | null = null;
      try {
        cache = await openQuickAddReadCache({ ownerId: ownerID });
        if (cancelled) { await cache.close().catch(() => undefined); return; }
        if (ownerChanged()) { await cache.close().catch(() => undefined); abandon(); return; }
        cacheRef.current = cache;
        setStorageReady(true);
        const [cachedWallets, cachedCategories, cachedTravel] = await Promise.all([
          cache.load("wallets"),
          cache.load("categories"),
          cache.load("travelEvents"),
        ]);
        if (cancelled) return;
        if (ownerChanged()) {
          cacheRef.current = null;
          await cache.close().catch(() => undefined);
          abandon();
          return;
        }
        if (cachedWallets || cachedCategories || cachedTravel) {
          setTravelKnown(cachedTravel !== null);
          const snapshotAt = Math.max(cachedWallets?.cachedAt ?? 0, cachedCategories?.cachedAt ?? 0, cachedTravel?.cachedAt ?? 0);
          paint(
            [...(cachedWallets?.data ?? [])],
            [...(cachedCategories?.data ?? [])],
            [...(cachedTravel?.data ?? [])],
            false,
            snapshotAt > 0 ? snapshotAt : null,
          );
          paintedFromCache = true;
          setLoading(false);
        }
      } catch {
        if (ownerChanged()) { abandon(); return; }
        cacheRef.current = null;
        setStorageReady(false);
        try { await cache?.close(); } catch { /* already closed */ }
        cache = null;
      }

      try {
        const [nextWallets, nextCategories, nextEvents] = await Promise.all([fetchWallets(), fetchCategories(), fetchTravelEvents()]);
        if (cancelled) return;
        if (ownerChanged()) { abandon(); return; }
        paint(nextWallets, nextCategories, nextEvents, true, null);
        setTravelKnown(true);
        setLoading(false);
        if (cache) {
          const savedAt = Date.now();
          // Only an authenticated GET result is persisted, and only for the
          // owner that started it. Storage failure never falls back to memory.
          await Promise.allSettled([
            cache.save("wallets", nextWallets, savedAt),
            cache.save("categories", nextCategories, savedAt),
            cache.save("travelEvents", nextEvents, savedAt),
          ]);
          if (ownerChanged()) { abandon(); return; }
        }
      } catch {
        if (cancelled) return;
        if (ownerChanged()) { abandon(); return; }
        setLoading(false);
        if (!paintedFromCache) setError(COPY.loadError);
      }
    })();

    return () => {
      cancelled = true;
      const cache = cacheRef.current;
      cacheRef.current = null;
      cache?.close().catch(() => undefined);
    };
  }, []);

  useEffect(() => () => {
    const runtime = runtimeRef.current;
    runtimeRef.current = null;
    runtime?.close().catch(() => undefined);
  }, []);

  // One fresh transaction-details capability probe per mount. The read fails
  // closed by itself (session fence on fetch and body read); this effect also
  // drops any answer that lands after unmount or an owner switch, so a late
  // response under a different owner can never unlock the detail fields.
  useEffect(() => {
    let cancelled = false;
    const session = readSession();
    const ownerID = session?.user.id ?? "";
    const sessionInstanceID = session?.sessionInstanceID ?? "";
    const token = session?.token ?? "";
    if (!ownerID || !token) {
      setDetailCapability("readonly");
      setReminderCapability("readonly");
      return;
    }
    const stillSameSession = () => !cancelled && currentOwnerID() === ownerID && readSession()?.sessionInstanceID === sessionInstanceID && readSession()?.token === token;
    void readTransactionDetailsCapability().then(async (result) => {
      if (!stillSameSession()) return;
      detailCapabilitySessionRef.current = result.allowed ? sessionInstanceID : "";
      setDetailCapability(result.allowed ? "editable" : "readonly");
      if (!result.allowed || !result.remindersSupported) {
        setReminderCapability("readonly");
        return;
      }
      try {
        const pushStatus = await fetchDailyReminderStatus(token);
        if (!stillSameSession()) return;
        const cap = pushStatus.capability;
        const vapidKey = cap.vapid_public_key?.trim() ?? "";
        if (!cap.operational || !cap.sender_configured || !cap.delivery_available || !vapidKey) {
          setReminderCapability("readonly");
          return;
        }
        const browser = detectBrowserPushAvailability();
        if (browser.kind !== "supported") {
          setReminderCapability("readonly");
          setReminderNotice(availabilityMessage(browser));
          return;
        }
        reminderVapidKeyRef.current = vapidKey;
        const hasActiveSub = pushStatus.subscriptions.some((sub) => !sub.revoked_at);
        setReminderCapability(hasActiveSub ? "editable" : "needs_registration");
      } catch {
        if (!stillSameSession()) return;
        setReminderCapability("readonly");
      }
    }).catch(() => {
      if (!stillSameSession()) return;
      detailCapabilitySessionRef.current = "";
      setDetailCapability("readonly");
      setReminderCapability("readonly");
    });
    return () => { cancelled = true; detailCapabilitySessionRef.current = ""; reminderVapidKeyRef.current = ""; };
  }, []);

  const registerReminderBrowser = async () => {
    if (registeringReminder || saving) return;
    const session = readSession();
    const ownerID = session?.user.id ?? "";
    const sessionInstanceID = session?.sessionInstanceID ?? "";
    const token = session?.token ?? "";
    const vapidKey = reminderVapidKeyRef.current;
    if (!ownerID || !token || !vapidKey || sessionInstanceID !== detailCapabilitySessionRef.current) {
      setReminderNotice(COPY.authChanged);
      return;
    }
    const stillSameSession = () => currentOwnerID() === ownerID && readSession()?.sessionInstanceID === sessionInstanceID && readSession()?.token === token;
    setRegisteringReminder(true);
    setReminderNotice("");
    try {
      const permission = await requestNotificationPermission();
      if (!stillSameSession()) return;
      if (permission !== "granted") {
        setReminderNotice(REMINDER_COPY.enableDenied);
        return;
      }
      const subscription = await subscribeToWebPush(vapidKey);
      if (!stillSameSession()) return;
      const payload = serializePushSubscription(subscription);
      const summary = await registerWebPushSubscription(payload, token);
      if (!stillSameSession()) return;
      rememberWebPushRegistration(ownerID, summary.id);
      setReminderCapability("editable");
    } catch {
      if (!stillSameSession()) return;
      setReminderNotice(REMINDER_COPY.registerFailed);
    } finally {
      if (stillSameSession()) setRegisteringReminder(false);
    }
  };

  const applicableCategories = useMemo(
    () => categories.filter((category) => categoryAppliesToTransaction(category, state.type, state.walletID, wallets.find(wallet => wallet.id === state.walletID)?.type)),
    [categories, state.type, state.walletID, wallets],
  );
  const travelOptions = useMemo(() => {
    const applicable = activeApplicableTravelEvents(travelEvents, state.walletID);
    const selected = travelEvents.find(event => event.id === state.travelEventID);
    if (selected && !applicable.some(event => event.id === selected.id)) return [selected, ...applicable];
    return applicable;
  }, [travelEvents, state.walletID, state.travelEventID]);
  const travelHint = transaction ? undefined : !travelKnown ? COPY.travelUnknown : travelOptions.length === 0
    ? "Chưa có chuyến đang hoạt động cho ví này."
    : travelOptions.length === 1
      ? "Chuyến đang hoạt động duy nhất được gắn sẵn; bạn có thể bỏ chọn."
      : `${travelOptions.length} chuyến đang hoạt động — chọn chuyến hoặc để trống.`;
  const jarOptions = useMemo(() => {
    const configured = (jarSummary?.items ?? []).filter(item => item.active || item.jar_id === state.jarID).map(item => ({ jar_id: item.jar_id, name: item.name, active: item.active }));
    const stableJarName = jarSummary?.jars.find(item => item.jar_id === state.jarID)?.name;
    if (state.jarID && !configured.some(item => item.jar_id === state.jarID)) configured.push({ jar_id: state.jarID, name: transaction?.jar_name ?? stableJarName ?? "Hũ không có cấu hình tháng", active: false });
    return configured;
  }, [jarSummary, state.jarID, transaction?.jar_name]);

  // WEB-TRAVEL-MANUAL-LINK-20261210: option list for the existing-row picker.
  // It is scoped to the server row's wallet (not the editable draft) and to
  // the row owner's trips only, so a foreign-owner row that leaked through the
  // API can never become an option. Ended and completed trips are offered,
  // like the native detail selector.
  const travelLinkOptions = useMemo(() => {
    if (!transaction || !travelLinkEligible) return [];
    const applicable = walletApplicableTravelEvents(ownedTravelEvents(travelEvents, transaction.owner_id), transaction.wallet_id);
    const linked = travelEvents.find(event => event.id === (transaction.travel_event_id ?? "") && event.owner_id === transaction.owner_id);
    if (linked && !applicable.some(event => event.id === linked.id)) return [linked, ...applicable];
    return applicable;
  }, [transaction, travelLinkEligible, travelEvents]);

  // Dirty ordinary fields block the travel apply: the keyed link write must
  // never ride a row whose form holds unsaved edits. Travel itself is not an
  // ordinary field, so its own picker choice never marks the form dirty.
  const ordinaryDirty = useMemo(() => {
    if (!transaction) return false;
    const baseline = initialState(transaction, timezone);
    return state.type !== baseline.type
      || state.amount !== baseline.amount
      || state.walletID !== baseline.walletID
      || (state.categoryID || "") !== (baseline.categoryID || "")
      || (state.jarID ?? "") !== (baseline.jarID ?? "")
      || state.occurredAt !== baseline.occurredAt
      || state.note !== baseline.note
      || state.includedInReports !== baseline.includedInReports
      || (state.people ?? "") !== (baseline.people ?? "")
      || (state.location ?? "") !== (baseline.location ?? "");
  }, [transaction, timezone, state]);

  // The keyed, online-only travel apply. One attempt keeps its frozen
  // key/body until the outcome resolves: an ambiguous transport failure (or
  // an unverifiable 200) retains the exact intent for the retry, while a 409,
  // auth loss or a terminal rejection releases the lock and never silently
  // re-keys. A verified success reloads the ledger and closes the editor so a
  // reopen can never carry a stale expected_version.
  const applyTravelLink = async () => {
    if (!transaction || !travelLinkEligible || travelLinkBusy || loading) return;
    if (ordinaryDirty) { setTravelLinkError(COPY.travelLinkDirty); return; }
    const session = readSession();
    if (!session || session.user.id !== transaction.owner_id) { setTravelLinkError(COPY.travelLinkAuth); return; }
    const attemptSessionInstanceID = session.sessionInstanceID;
    const attemptGeneration = travelLinkSessionRef.current;
    const fenceIsCurrent = () =>
      travelLinkSessionRef.current === attemptGeneration
      && readSession()?.sessionInstanceID === attemptSessionInstanceID
      && readSession()?.user.id === transaction.owner_id;
    let intent = travelLinkAttemptRef.current;
    if (!intent) {
      try {
        intent = buildTransactionTravelLinkIntent({
          transactionID: transaction.id,
          eventID: travelLinkChoice || null,
          expectedVersion: transaction.version,
          idempotencyKey: freshTransactionIdempotencyKey(),
        });
      } catch {
        setTravelLinkError(COPY.keyUnavailable);
        return;
      }
      travelLinkAttemptRef.current = intent;
    }
    setTravelLinkError("");
    setTravelLinkBusy(true);
    try {
      await applyTransactionTravelLink(intent, { ownerID: transaction.owner_id }, session.token);
      // An owner switch or same-owner re-login between apply and completion
      // can never claim success, refresh a ledger or close anything under the
      // new session: the fence drops the completion entirely.
      if (!fenceIsCurrent()) return;
      travelLinkAttemptRef.current = null;
      setTravelLinkAwaitingResolution(false);
      onSaved();
      onClose();
    } catch (error) {
      if (!fenceIsCurrent()) return;
      const kind = error instanceof TransactionTravelLinkError ? error.kind : "ambiguous";
      if (kind === "ambiguous") {
        setTravelLinkAwaitingResolution(true);
        setTravelLinkError(COPY.travelLinkAmbiguous);
        return;
      }
      travelLinkAttemptRef.current = null;
      setTravelLinkAwaitingResolution(false);
      setTravelLinkError(kind === "conflict" ? COPY.travelLinkConflict : kind === "auth" ? COPY.travelLinkAuth : COPY.travelLinkRejected);
    } finally {
      if (fenceIsCurrent()) setTravelLinkBusy(false);
    }
  };

  const changeScope = (updates: Partial<Pick<EditorState, "type" | "walletID">>) => {
    setState((current) => {
      const next = { ...current, ...updates };
      const selected = categories.find((category) => category.id === next.categoryID);
      if (selected && !categoryAppliesToTransaction(selected, next.type, next.walletID, wallets.find(wallet => wallet.id === next.walletID)?.type)) next.categoryID = "";
      if (!next.categoryID) next.categoryID = categories.find(category => categoryAppliesToTransaction(category, next.type, next.walletID, wallets.find(wallet => wallet.id === next.walletID)?.type))?.id || "";
      if (!transaction) {
        const applicable = activeApplicableTravelEvents(travelEvents, next.walletID);
        if (travelTouchedRef.current) {
          if (next.travelEventID && !applicable.some(event => event.id === next.travelEventID)) next.travelEventID = "";
        } else {
          next.travelEventID = defaultTravelEventID(travelEvents, next.walletID) ?? "";
        }
      }
      return next;
    });
  };

  const changeTravel = (travelEventID: string) => {
    travelTouchedRef.current = true;
    setState(current => ({ ...current, travelEventID }));
  };

  // Opens (or reuses) the owner-bound durable runtime. Returns null when the
  // current session or storage cannot own a new intent; the error is already set.
  const openOwnedRuntime = async (): Promise<{ ownerID: string; runtime: QuickAddOfflineRuntime } | null> => {
    const ownerID = currentOwnerID();
    if (!ownerID) {
      setError(COPY.authChanged);
      return null;
    }
    if (!storageReady || !cacheRef.current) {
      setError(COPY.storageUnavailable);
      return null;
    }
    let runtime = runtimeRef.current;
    try {
      if (!runtime || runtime.ownerId !== ownerID) {
        if (runtime) await runtime.close().catch(() => undefined);
        runtimeRef.current = null;
        runtime = await openQuickAddOfflineRuntime({ ownerId: ownerID });
        runtimeRef.current = runtime;
      }
    } catch (caught) {
      setQueueCategory(null);
      setError(enqueueErrorMessage(caught));
      return null;
    }
    if (currentOwnerID() !== ownerID) {
      setQueueCategory(null);
      setError(COPY.authChanged);
      return null;
    }
    return { ownerID, runtime };
  };

  // Foreground drain with a fresh capability check and receipt validation. A
  // failure here cannot erase the durable intent; the persisted state decides
  // whether the UI may ever report it as server-saved.
  const reportQueuedReceipt = async (runtime: QuickAddOfflineRuntime, receipt: QuickAddQueueReceipt): Promise<void> => {
    queuedReceiptRef.current = receipt;
    onQueueChanged?.();
    try { await runtime.drain(); } catch { /* keep the queued row for retry */ }
    let persistedState: string = receipt.state;
    try {
      const statuses = await runtime.listStatuses();
      persistedState = statuses.find((row) => row.rowId === receipt.rowId)?.state ?? persistedState;
    } catch { /* never assume applied without a readable status */ }
    const category = classifyQuickAddCreateState(persistedState);
    onQueueChanged?.();
    if (category === "verified") {
      onSaved();
      onClose();
      return;
    }
    setQueueOperation(receipt.operation);
    setError("");
    setQueueCategory(category);
  };

  const submitThroughRuntime = async (operation: QuickAddCreateOperation, body: Record<string, unknown>) => {
    const opened = await openOwnedRuntime();
    if (!opened) return;
    const { ownerID, runtime } = opened;
    // Reopening the sheet loses in-memory identity, so ask the owner's durable
    // queue for the same non-terminal operation+body before enqueue. This keeps
    // the original UUID across close/reopen; applied rows are excluded so an
    // identical entry that already verified still gets a fresh UUID.
    let reusable: Awaited<ReturnType<QuickAddOfflineRuntime["findReusableIntent"]>>;
    try {
      reusable = await runtime.findReusableIntent({ operation, body });
    } catch (caught) {
      setQueueCategory(null);
      setError(enqueueErrorMessage(caught));
      return;
    }
    if (currentOwnerID() !== ownerID) {
      setQueueCategory(null);
      setError(COPY.authChanged);
      return;
    }
    // No non-terminal match means this is a distinct draft: mint a fresh UUID.
    let idempotencyKey: string;
    try {
      idempotencyKey = reusable?.idempotencyKey ?? nextTransactionCreateIntent(null, JSON.stringify(body)).key;
    } catch {
      setError(COPY.keyUnavailable);
      return;
    }
    if (operation === "transaction.create") {
      if (reusable?.body) {
        // Historical id-less creates and new client-ID creates both replay the
        // exact durable body. Re-deriving after a close would fork the receipt.
        body = { ...reusable.body };
      } else {
        const clientId = await deriveClientTransactionRowId(idempotencyKey);
        if (currentOwnerID() !== ownerID) { setError(COPY.authChanged); return; }
        if (!clientId) { setError(COPY.keyUnavailable); return; }
        body = { ...body, id: clientId };
      }
    }
    let receipt: QuickAddQueueReceipt;
    try {
      receipt = await runtime.enqueueCreate({ operation, idempotencyKey, body });
    } catch (caught) {
      setQueueCategory(null);
      setError(enqueueErrorMessage(caught));
      return;
    }
    await reportQueuedReceipt(runtime, receipt);
  };

  const submitMutationThroughRuntime = async (
    operation: QuickAddMutationOperation,
    targetId: string,
    body: Record<string, unknown>,
  ) => {
    const opened = await openOwnedRuntime();
    if (!opened) return;
    const { ownerID, runtime } = opened;
    let reusable: Awaited<ReturnType<QuickAddOfflineRuntime["findReusableIntent"]>>;
    try {
      reusable = await runtime.findReusableIntent({ operation, body, targetId });
    } catch (caught) {
      setQueueCategory(null);
      setError(enqueueErrorMessage(caught));
      return;
    }
    if (currentOwnerID() !== ownerID) {
      setQueueCategory(null);
      setError(COPY.authChanged);
      return;
    }
    let idempotencyKey: string;
    try {
      idempotencyKey = reusable?.idempotencyKey ?? freshTransactionIdempotencyKey();
    } catch {
      setError(COPY.keyUnavailable);
      return;
    }
    let receipt: QuickAddQueueReceipt;
    try {
      receipt = await runtime.enqueueMutation({ operation, idempotencyKey, targetId, body });
    } catch (caught) {
      setQueueCategory(null);
      setError(enqueueErrorMessage(caught));
      return;
    }
    await reportQueuedReceipt(runtime, receipt);
  };

  const submitQueuedCreateEdit = async (input: TransactionInput, detailWrites: TransactionDetailWrites | undefined): Promise<void> => {
    if (!transaction || !offlineCreateRowID) return;
    const opened = await openOwnedRuntime();
    if (!opened) return;
    const { runtime } = opened;
    const parent = await runtime.getCreateRow(offlineCreateRowID);
    if (!parent || parent.body.id !== transaction.id) { setError(COPY.intentConflict); return; }
    const patch = buildQuickAddTransactionUpdateBody(input, 1, detailWrites);
    if (isProvablyUnsentCreate(parent)) {
      // The sender has never claimed this key. Keep the original client ID and
      // frozen travel choice while replacing the ordinary fields in one write.
      const body = { ...parent.body, ...patch };
      delete body.expected_version;
      try {
        const receipt = await runtime.rewriteUnsentCreate(parent.rowId, body);
        await reportQueuedReceipt(runtime, receipt);
        return;
      } catch (caught) {
        // A sender claim may win the IndexedDB transaction race. Re-read before
        // choosing the dependent PATCH; any other state stays fail-closed.
        if (!(caught instanceof QuickAddOfflineError) || caught.code !== "invalid_state") {
          setError(enqueueErrorMessage(caught)); return;
        }
        const latest = await runtime.getCreateRow(offlineCreateRowID);
        if (!latest || latest.body.id !== transaction.id || isProvablyUnsentCreate(latest)) {
          setError(COPY.intentConflict); return;
        }
      }
    }
    // The first create may already have reached the server. The outbox holds
    // this PATCH until its parent has a verified receipt, then freezes the
    // receipt's actual version into the child before its first HTTP claim.
    await submitMutationThroughRuntime("transaction.update", transaction.id, patch);
  };

  const submit = async () => {
    if (saving || loading || travelLinkBusy) return;
    if (mode === "transfer") {
      const amount = Number(transferState.amount);
      if (!wallets.some(wallet => wallet.id === transferState.sourceWalletID) || !wallets.some(wallet => wallet.id === transferState.destinationWalletID) || transferState.sourceWalletID === transferState.destinationWalletID || !Number.isSafeInteger(amount) || amount <= 0 || !Number.isFinite(Date.parse(transferState.occurredAt))) {
        setError("Hãy chọn hai ví khác nhau và nhập số tiền nguyên lớn hơn 0.");
        return;
      }
      let occurredAt: string;
      try { occurredAt = instantFromLocalDateTime(transferState.occurredAt, timezone); }
      catch { setError("Giờ này không tồn tại trong múi giờ đã chọn. Hãy chọn thời điểm khác."); return; }
      try {
        setSaving(true);
        setError("");
        setQueueCategory(null);
        const input: TransferInput = { source_wallet_id: transferState.sourceWalletID, destination_wallet_id: transferState.destinationWalletID, amount, occurred_at: occurredAt, note: transferState.note.trim() || undefined };
        const payload = buildQuickAddTransferBody(input);
        await submitThroughRuntime("transfer.create", payload);
      } finally { setSaving(false); }
      return;
    }
    const amount = Number(state.amount);
    if (!wallets.some(wallet => wallet.id === state.walletID) || !Number.isSafeInteger(amount) || amount <= 0 || !Number.isFinite(Date.parse(state.occurredAt))) {
      setError(COPY.validationError);
      return;
    }
    if (!state.categoryID || !applicableCategories.some(category => category.id === state.categoryID)) {
      setError("Hãy chọn nhóm phù hợp với loại giao dịch và ví.");
      return;
    }
    if (!transaction && !travelKnown) {
      setError(COPY.travelUnknown);
      return;
    }
    let occurredAt: string;
    try { occurredAt = instantFromLocalDateTime(state.occurredAt, timezone); }
    catch { setError("Giờ này không tồn tại trong múi giờ đã chọn. Hãy chọn thời điểm khác."); return; }
    if (jarAssignmentNeedsSelection(state.jarID, jarOptions, transaction?.occurred_at, occurredAt)) {
      setError("Hũ đã gỡ khỏi tháng này. Hãy bỏ chọn hoặc chọn một hũ đang hoạt động cho tháng giao dịch.");
      return;
    }
    // Detail writes exist only under a proved `transaction_details_v1`
    // capability; client validation mirrors native 10/80/200 copy and stops
    // before any network or queue write.
    if (detailCapability === "editable" && readSession()?.sessionInstanceID !== detailCapabilitySessionRef.current) {
      setError(COPY.authChanged);
      return;
    }
    const detailEditable = detailCapability === "editable";
    const reminderEditable = detailEditable && reminderCapability === "editable";
    const detailNames = normalizeTransactionPeople(state.people ?? "");
    const detailLocation = state.location ?? "";
    let remindAtInstant = "";
    if (reminderEditable && state.remindAt?.trim()) {
      try {
        remindAtInstant = instantFromLocalDateTime(state.remindAt, timezone);
      } catch {
        setError("Thời điểm nhắc nhở không hợp lệ.");
        return;
      }
    }
    const detailDraft = { people: state.people ?? "", location: detailLocation, remindAt: remindAtInstant };
    if (detailEditable) {
      const detailError = transactionDetailsValidation(detailNames, detailLocation);
      if (detailError) { setError(detailError); return; }
    }
    const input: TransactionInput = {
      wallet_id: state.walletID,
      category_id: state.categoryID,
      jar_id: state.jarID || null,
      type: state.type,
      amount,
      occurred_at: occurredAt,
      note: state.note.trim() || undefined,
      included_in_reports: state.includedInReports,
      travel_event_id: state.travelEventID || null,
    };
    if (detailEditable) {
      input.with = detailNames.length > 0 ? detailNames : undefined;
      input.location_label = detailLocation;
    }
    if (reminderEditable && remindAtInstant) {
      input.remind_at = remindAtInstant;
    }
    // Edit semantics: write only what differs from the opened row so an
    // untouched key is preserved by omission while a clear sends an explicit
    // empty array/empty text. Without the capability every value is preserved.
    const detailWrites = buildTransactionDetailWrites(
      detailDraft,
      transaction ? transactionDetailsDraftFromTransaction(transaction) : null,
      detailEditable,
      reminderEditable,
    );
    try {
      setSaving(true);
      setError("");
      setQueueCategory(null);
      if (transaction) {
        if (offlineCreateRowID) {
          await submitQueuedCreateEdit(input, detailWrites);
          return;
        }
        if (!Number.isSafeInteger(transaction.version) || transaction.version <= 0) {
          setError(COPY.versionUnavailable);
          return;
        }
        // Ordinary PATCH excludes travel; the form does not expose a travel edit
        // for an existing row, so no unsupported change is silently dropped.
        // S1 detail writes spread on top: key presence is the wire signal, so
        // an untouched field is preserved by omission while a clear carries an
        // explicit empty array / empty text.
        const payload = { ...buildQuickAddTransactionUpdateBody(input, transaction.version), ...(detailWrites ?? {}) };
        await submitMutationThroughRuntime("transaction.update", transaction.id, payload);
        return;
      }
      const payload = buildQuickAddTransactionBody(input, state.travelEventID || null);
      await submitThroughRuntime("transaction.create", payload);
    } catch {
      setError(COPY.saveError);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (saving || travelLinkBusy || !transaction || !window.confirm(COPY.confirmDelete)) return;
    if (!Number.isSafeInteger(transaction.version) || transaction.version <= 0) {
      setError(COPY.versionUnavailable);
      return;
    }
    try {
      setSaving(true);
      setError("");
      setQueueCategory(null);
      if (offlineCreateRowID) {
        const opened = await openOwnedRuntime();
        if (!opened) return;
        const parent = await opened.runtime.getCreateRow(offlineCreateRowID);
        if (!parent || parent.body.id !== transaction.id) { setError(COPY.intentConflict); return; }
        if (isProvablyUnsentCreate(parent)) {
          try {
            await opened.runtime.cancelUnsentCreate(parent.rowId);
            onQueueChanged?.(); onSaved(); onClose();
            return;
          } catch (caught) {
            if (!(caught instanceof QuickAddOfflineError) || caught.code !== "invalid_state") {
              setError(enqueueErrorMessage(caught)); return;
            }
            const latest = await opened.runtime.getCreateRow(offlineCreateRowID);
            if (!latest || latest.body.id !== transaction.id || isProvablyUnsentCreate(latest)) {
              setError(COPY.intentConflict); return;
            }
          }
        }
      }
      const payload = buildQuickAddTransactionDeleteBody(transaction.version);
      await submitMutationThroughRuntime("transaction.delete", transaction.id, payload);
    } catch {
      setError(COPY.deleteError);
    } finally {
      setSaving(false);
    }
  };

  let validTime = true;
  try { instantFromLocalDateTime(state.occurredAt, timezone); } catch { validTime = false; }
  const transferValid = wallets.some(wallet => wallet.id === transferState.sourceWalletID) && wallets.some(wallet => wallet.id === transferState.destinationWalletID) && transferState.sourceWalletID !== transferState.destinationWalletID && Number.isSafeInteger(Number(transferState.amount)) && Number(transferState.amount) > 0 && (() => { try { instantFromLocalDateTime(transferState.occurredAt, timezone); return true; } catch { return false; } })();
  const valid = mode === "transfer" ? transferValid : wallets.some(wallet => wallet.id === state.walletID) && applicableCategories.some(category => category.id === state.categoryID) && Number.isSafeInteger(Number(state.amount)) && Number(state.amount) > 0 && validTime;
  const queueLocked = queueCategory === "queued" || queueCategory === "blocked";
  const fieldsDisabled = saving || loading || queueLocked || travelLinkBusy;
  const queueText = queueCategory ? queueMessage(queueOperation ?? (mode === "transfer" ? "transfer.create" : "transaction.create"), queueCategory) : "";
  const queueTone: "muted" | "danger" = queueCategory === "conflict" || queueCategory === "rejected" ? "danger" : "muted";
  const changeState = (next: EditorState) => {
    if (queueCategory === "conflict" || queueCategory === "rejected") setQueueCategory(null);
    setState(next);
  };
  const changeTransferState = (next: TransferFormState) => {
    if (queueCategory === "conflict" || queueCategory === "rejected") setQueueCategory(null);
    setTransferState(next);
  };
  // Manual retry for an already-durable intent. It never re-enqueues a new
  // intent: the same row is drained and its persisted state decides whether the
  // sheet may finally report server-saved.
  const resyncQueued = async () => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const receipt = queuedReceiptRef.current;
    onQueueChanged?.();
    try { await runtime.drain(); } catch { /* keep the row for the next retry */ }
    let persistedState: string | null = null;
    if (receipt) {
      try {
        const statuses = await runtime.listStatuses();
        persistedState = statuses.find((row) => row.rowId === receipt.rowId)?.state ?? null;
      } catch { /* never assume applied without a readable status */ }
    }
    onQueueChanged?.();
    if (!receipt) return;
    const category = classifyQuickAddCreateState(persistedState ?? receipt.state);
    if (category === "verified") {
      onSaved();
      onClose();
      return;
    }
    setQueueOperation(receipt.operation);
    setError("");
    setQueueCategory(category);
  };
  const retryingQueued = queueCategory === "queued" || queueCategory === "blocked";

  return <BaseBottomSheet presentation="form" closingDisabled={saving} title={transaction ? COPY.editTitle : duplicateFrom ? COPY.duplicateTitle : transferOnly ? "Chuyển tiền đến ví khác" : COPY.addTitle} closeLabel="Hủy" onClose={() => { if (!saving) onClose(); }}
    footer={<div className="flex gap-3"><BaseButton className="flex-1" size="lg" loading={saving} disabled={loading || (retryingQueued && queueOperation === "transaction.delete") || (!retryingQueued && !valid)} onClick={() => { if (retryingQueued) void resyncQueued(); else void submit(); }}>{retryingQueued ? COPY.resync : "Lưu"}</BaseButton>{transaction && onDuplicate ? <BaseButton variant="ghost" disabled={saving} aria-label={COPY.duplicate} onClick={onDuplicate}><Copy size={20} /></BaseButton> : null}{transaction ? <BaseButton variant="danger" disabled={saving} aria-label={COPY.delete} onClick={() => void remove()}><Trash2 size={20} /></BaseButton> : !duplicateFrom && onAiEntry ? <BaseButton disabled={saving} aria-label="Nhập bằng AI từ ảnh hoặc nội dung" onClick={onAiEntry}><ImagePlus size={22} /></BaseButton> : null}</div>}>
    <div className="space-y-3">
      {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      {queueCategory ? <StatusMessage tone={queueTone}>{queueText}</StatusMessage> : null}
      {!dataFresh && lastKnownAt !== null ? <StatusMessage>{`${COPY.lastKnownPrefix}${formatLastKnown(lastKnownAt)}${COPY.lastKnownSuffix}`}</StatusMessage> : null}
      {loading ? <StatusMessage>{COPY.loading}</StatusMessage> : null}
      {!loading && wallets.length === 0 ? <StatusMessage variant="plain">{COPY.noWallet}</StatusMessage> : null}
      {mode === "transfer" && !transaction ? <TransferFields state={transferState} onChange={changeTransferState} wallets={wallets} disabled={fieldsDisabled} /> : <TransactionFields state={state} onChange={changeState} wallets={wallets} categories={categories} jars={jarOptions} travel={!transaction ? { events: travelOptions, value: state.travelEventID ?? "", onChange: changeTravel, hint: travelHint } : undefined} details={{ editable: detailCapability === "editable" && readSession()?.sessionInstanceID === detailCapabilitySessionRef.current, reminderEditable: detailCapability === "editable" && reminderCapability === "editable" && readSession()?.sessionInstanceID === detailCapabilitySessionRef.current, canRegisterReminder: detailCapability === "editable" && reminderCapability === "needs_registration" && readSession()?.sessionInstanceID === detailCapabilitySessionRef.current, registeringReminder, reminderNotice: reminderNotice || null, onRegisterReminder: () => void registerReminderBrowser(), remindAt: transaction?.remind_at ?? null, timezone, gatedNotice: COPY.detailsUnsupported }} disabled={fieldsDisabled} />}
      {transaction && travelLinkEligible && mode === "transaction" ? (
        <SurfaceCard tone="form" padding="md">
          <div className="space-y-3">
            <FormField label={COPY.travelLinkSection}>
              <BaseSelect aria-label={COPY.travelLinkSelect} disabled={fieldsDisabled || travelLinkAwaitingResolution} value={travelLinkChoice} onChange={(event) => { setTravelLinkChoice(event.target.value); setTravelLinkError(""); }}>
                <option value="">{COPY.travelLinkNone}</option>
                {travelLinkOptions.map((event) => <option key={event.id} value={event.id}>{event.name}</option>)}
              </BaseSelect>
              <Text as="p" size="xs" tone="secondary">{COPY.travelLinkHint}</Text>
            </FormField>
            {travelLinkError ? <StatusMessage tone="danger">{travelLinkError}</StatusMessage> : null}
            <BaseButton className="w-full" loading={travelLinkBusy} disabled={loading} onClick={() => { void applyTravelLink(); }}>
              {travelLinkAwaitingResolution ? COPY.travelLinkRetry : COPY.travelLinkApply}
            </BaseButton>
          </div>
        </SurfaceCard>
      ) : null}
      {!transaction && onAiEntry && mode === "transaction" ? <BaseButton variant="ghost" className="w-full" disabled={fieldsDisabled} onClick={onAiEntry}>Nhập bằng AI</BaseButton> : null}
    </div>
  </BaseBottomSheet>;
}
