import { ApiError, apiRequest } from "./api";
import { getStoredToken } from "./auth";
import { dateKeyAt } from "./accountTime";

/**
 * Owner-scoped bank notification import client mirroring the native
 * FinanceAPI bank-import methods and the Go handler contract in
 * backend/internal/controller/http/bank_notification_handler.go.
 *
 * Deliberately absent: raw notification submission, device-authority
 * issue/revoke, shortcut secrets and push/device tokens. Those stay iOS-only.
 */

export type BankImportStatus = "pending_review" | "committed" | "duplicate" | "rejected";

export type BankNotificationImport = {
  id: string;
  request_id?: string;
  source_application: string;
  /** Always masked by the server MarshalJSON; never a full account number. */
  account_identifier?: string;
  mode: string;
  status: BankImportStatus | string;
  type?: "expense" | "income" | string;
  amount?: number;
  occurred_at: string;
  wallet_id?: string | null;
  category_id?: string | null;
  transaction_id?: string | null;
  included_in_reports?: boolean;
  review_reason?: string;
  created_at?: string;
  updated_at?: string;
  expires_at?: string;
};

export type BankNotificationMapping = {
  id: string;
  source_application: string;
  /** Masked by the server; never reuse as an edit/create input. */
  account_identifier: string;
  wallet_id: string;
  category_id: string;
  mode: string;
  included_in_reports: boolean;
  created_at?: string;
  updated_at?: string;
};

export type BankNotificationMappingInput = {
  source_application: string;
  account_identifier: string;
  wallet_id: string;
  category_id: string;
  mode: string;
  included_in_reports: boolean;
};

export const BANK_IMPORTS_API_PATH = "/api/v1/notification-imports";
export const BANK_IMPORT_MAPPINGS_API_PATH = `${BANK_IMPORTS_API_PATH}/mappings`;

export function bankImportApprovePath(id: string): string {
  return `${BANK_IMPORTS_API_PATH}/${encodeURIComponent(id)}/approve`;
}

export function bankImportRejectPath(id: string): string {
  return `${BANK_IMPORTS_API_PATH}/${encodeURIComponent(id)}/reject`;
}

export function bankImportMappingPath(id: string): string {
  return `${BANK_IMPORT_MAPPINGS_API_PATH}/${encodeURIComponent(id)}`;
}

export function fetchBankNotificationImports(limit = 50): Promise<BankNotificationImport[]> {
  const bounded = Math.max(1, Math.min(100, Math.trunc(limit) || 50));
  return apiRequest<BankNotificationImport[]>(`${BANK_IMPORTS_API_PATH}?limit=${bounded}`, {}, getStoredToken());
}

export function fetchBankNotificationMappings(): Promise<BankNotificationMapping[]> {
  return apiRequest<BankNotificationMapping[]>(BANK_IMPORT_MAPPINGS_API_PATH, {}, getStoredToken());
}

/**
 * Approval override body only. It intentionally omits `notification_text`,
 * `source_text` and any caller-supplied source hash: the server keeps the
 * canonical hash and owner scope.
 */
export type BankImportApprovalDraft = { walletID: string; categoryID: string };

export function approveBankNotificationImport(
  id: string,
  draft: BankImportApprovalDraft,
  idempotencyKey: string,
): Promise<BankNotificationImport> {
  const key = idempotencyKey.trim();
  if (!key) throw new Error("bank import approval requires an Idempotency-Key");
  const body: { wallet_id?: string; category_id?: string } = {};
  const walletID = draft.walletID.trim();
  const categoryID = draft.categoryID.trim();
  if (walletID) body.wallet_id = walletID;
  if (categoryID) body.category_id = categoryID;
  return apiRequest<BankNotificationImport>(bankImportApprovePath(id), {
    method: "POST",
    headers: { "Idempotency-Key": key },
    body: JSON.stringify(body),
  }, getStoredToken());
}

/** Reject only changes the inbox state; no ledger row is created. */
export function rejectBankNotificationImport(id: string): Promise<BankNotificationImport> {
  return apiRequest<BankNotificationImport>(bankImportRejectPath(id), { method: "POST" }, getStoredToken());
}

/**
 * Creates or upserts by owner + source application + full account identifier.
 * The response identifier is masked, so callers must not feed it back into
 * this input.
 */
export function createBankNotificationMapping(input: BankNotificationMappingInput): Promise<BankNotificationMapping> {
  if (isMaskedBankAccountIdentifier(input.account_identifier)) {
    throw new Error("masked account identifiers cannot create a bank notification mapping");
  }
  return apiRequest<BankNotificationMapping>(BANK_IMPORT_MAPPINGS_API_PATH, {
    method: "POST",
    body: JSON.stringify(input),
  }, getStoredToken());
}

export function deleteBankNotificationMapping(id: string): Promise<void> {
  return apiRequest<void>(bankImportMappingPath(id), { method: "DELETE" }, getStoredToken());
}

// --- Approval retry identity (pure, shared by panel and tests) ---

export type BankImportApprovalIntent = {
  key: string;
  importID: string;
  draft: BankImportApprovalDraft;
};

export type BankImportApprovalIntentSlots = Record<string, BankImportApprovalIntent>;

function normalizeApprovalDraft(draft: BankImportApprovalDraft): BankImportApprovalDraft {
  return { walletID: draft.walletID.trim(), categoryID: draft.categoryID.trim() };
}

function sameApprovalDraft(a: BankImportApprovalDraft, b: BankImportApprovalDraft): boolean {
  return a.walletID === b.walletID && a.categoryID === b.categoryID;
}

function freshApprovalKey(): string {
  const random = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random()}`;
  return `bank-import-approval-${random}`;
}

/**
 * Reuses the pending key only for the same import and the same exact override
 * pair. A retry after an ambiguous timeout therefore replays server-side, while
 * an edited wallet/category mints a fresh key before the next attempt.
 */
export function nextBankImportApprovalIntent(
  current: BankImportApprovalIntent | null,
  importID: string,
  draft: BankImportApprovalDraft,
): BankImportApprovalIntent {
  const normalized = normalizeApprovalDraft(draft);
  if (current && current.importID === importID && sameApprovalDraft(current.draft, normalized)) return current;
  return { key: freshApprovalKey(), importID, draft: normalized };
}

/** One slot per import so approving A cannot overwrite or consume B's key. */
export function upsertBankImportApprovalIntent(
  slots: BankImportApprovalIntentSlots,
  importID: string,
  draft: BankImportApprovalDraft,
): BankImportApprovalIntentSlots {
  return { ...slots, [importID]: nextBankImportApprovalIntent(slots[importID] ?? null, importID, draft) };
}

export function clearBankImportApprovalIntentSlot(
  slots: BankImportApprovalIntentSlots,
  importID: string,
): BankImportApprovalIntentSlots {
  if (!(importID in slots)) return slots;
  const next = { ...slots };
  delete next[importID];
  return next;
}

/** Drops keys for imports that are no longer awaiting review after a reload. */
export function pruneBankImportApprovalIntents(
  slots: BankImportApprovalIntentSlots,
  imports: Pick<BankNotificationImport, "id" | "status">[],
): BankImportApprovalIntentSlots {
  const pending = new Set(imports.filter(item => item.status === "pending_review").map(item => item.id));
  const next: BankImportApprovalIntentSlots = {};
  for (const [importID, intent] of Object.entries(slots)) {
    if (pending.has(importID)) next[importID] = intent;
  }
  return next;
}

// --- Owner/stale response gate ---

export type BankImportRequestKey = { ownerID: string; generation: number };

/**
 * Monotonic owner generation gate. `start` resets the generation on owner
 * change, and `accepts` rejects any response that is not the newest request for
 * the current owner. Previous-owner and slower same-owner responses never paint.
 */
export class BankImportRequestGate {
  private ownerID: string;
  private generation = 0;

  constructor(ownerID = "") {
    this.ownerID = ownerID;
  }

  start(ownerID: string): BankImportRequestKey {
    if (ownerID !== this.ownerID) {
      this.ownerID = ownerID;
      this.generation = 0;
    }
    this.generation += 1;
    return { ownerID, generation: this.generation };
  }

  accepts(key: BankImportRequestKey): boolean {
    return key.ownerID === this.ownerID && key.generation === this.generation;
  }
}

// --- Pure presentation helpers ---

export function isBankImportPending(item: Pick<BankNotificationImport, "status">): boolean {
  return item.status === "pending_review";
}

export function bankImportStatusLabel(status: string): string {
  switch (status) {
    case "committed": return "Đã ghi";
    case "duplicate": return "Trùng";
    case "rejected": return "Đã bỏ qua";
    case "pending_review": return "Chờ duyệt";
    default: return "Chờ duyệt";
  }
}

export function bankImportStatusTone(status: string): "success" | "muted" | "danger" {
  if (status === "committed") return "success";
  if (status === "duplicate" || status === "rejected" || status === "pending_review") return "muted";
  return "danger";
}

export function bankImportTypeLabel(type?: string): string {
  return type === "income" ? "Thu" : "Chi";
}

export function bankImportAmountLabel(amount?: number): string {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) return "Chưa đọc được số tiền";
  return `${amount.toLocaleString("vi-VN")} đ`;
}

/** Account-timezone `dd/MM/yyyy`; unparseable instants fall back to the raw value. */
export function bankImportDateLabel(occurredAt: string, timezone: string): string {
  const key = dateKeyAt(occurredAt, timezone);
  if (!key) return occurredAt;
  const [year, month, day] = key.split("-");
  return `${day}/${month}/${year}`;
}

// --- Mapping draft (full identifier only) ---

export type BankMappingDraft = {
  sourceApplication: string;
  accountIdentifier: string;
  walletID: string;
  categoryID: string;
  mode: string;
  includedInReports: boolean;
};

export const EMPTY_BANK_MAPPING_DRAFT: BankMappingDraft = {
  sourceApplication: "",
  accountIdentifier: "",
  walletID: "",
  categoryID: "",
  mode: "review",
  includedInReports: true,
};

/** API responses mask with `*` (and some owners may paste `•`). Never accept it. */
export function isMaskedBankAccountIdentifier(value: string): boolean {
  return /[*•]/.test(value);
}

export type BankMappingParseResult =
  | { ok: true; input: BankNotificationMappingInput }
  | { ok: false; error: string };

export function parseBankMappingDraft(draft: BankMappingDraft): BankMappingParseResult {
  const sourceApplication = draft.sourceApplication.trim();
  const accountIdentifier = draft.accountIdentifier.trim();
  const walletID = draft.walletID.trim();
  const categoryID = draft.categoryID.trim();
  const mode = draft.mode.trim();
  if (!sourceApplication) return { ok: false, error: "Nhập tên ứng dụng ngân hàng." };
  if (!accountIdentifier) return { ok: false, error: "Nhập số tài khoản đầy đủ." };
  if (isMaskedBankAccountIdentifier(accountIdentifier)) {
    return { ok: false, error: "Không dùng giá trị đã che làm số tài khoản. Nhập số đầy đủ." };
  }
  if (!walletID || !categoryID) return { ok: false, error: "Chọn ví và danh mục cho mapping." };
  if (mode !== "review" && mode !== "automatic") return { ok: false, error: "Chế độ mapping không hợp lệ." };
  return {
    ok: true,
    input: {
      source_application: sourceApplication,
      account_identifier: accountIdentifier,
      wallet_id: walletID,
      category_id: categoryID,
      mode,
      included_in_reports: draft.includedInReports,
    },
  };
}

export function bankMappingModeLabel(mode: string): string {
  return mode === "automatic" ? "Tự động" : "Duyệt trước";
}

// --- Error classification ---

export function isBankImportConflictError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

export function isBankImportNotFoundError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 404) return true;
  const payload = error.payload as { code?: unknown } | null;
  return Boolean(payload && typeof payload === "object" && payload.code === "BANK_NOTIFICATION_NOT_FOUND");
}