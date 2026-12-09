import { BaseButton } from "../atoms/BaseButton";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import type { OfflineOutboxRow } from "../../services/offlineOutbox";
import { isCanonicalLowercaseUuid } from "../../services/clientTransactionId";
import type { QuickAddQueueSnapshot } from "../../services/quickAddQueueLifecycle";
import { formatVND } from "../utils/format";

export const QUICK_ADD_QUEUE_COPY = {
  title: "Hàng đợi Quick Add",
  pending: (count: number) => `${count} giao dịch đang chờ đồng bộ`,
  blocked: (count: number) => `${count} giao dịch đang giữ vì phiên đăng nhập đã thay đổi`,
  conflict: (count: number) => `${count} giao dịch bị máy chủ báo xung đột`,
  rejected: (count: number) => `${count} giao dịch bị máy chủ từ chối`,
  draining: "Đang kiểm tra và gửi lại các giao dịch đang chờ...",
  storage: "Trình duyệt không thể đọc hàng đợi trên thiết bị này. Dữ liệu chưa được xác nhận là đã lưu.",
  pendingNote: "Chỉ giao dịch có biên nhận hợp lệ từ máy chủ mới được tính là đã lưu. Hàng đợi chỉ được gửi khi trang đang mở.",
  blockedNote: "Đăng nhập lại đúng tài khoản để tiếp tục đồng bộ. Giao dịch chưa được máy chủ xác nhận.",
  problemNote: "Các giao dịch này chưa được lưu. Hãy kiểm tra lại sổ giao dịch trước khi tạo lại.",
  retry: "Thử đồng bộ",
} as const;

export const QUICK_ADD_MUTATION_COPY = {
  create: "Thêm giao dịch",
  cancelUnsentCreate: "Bỏ giao dịch chưa gửi",
  queueDeleteAfterCreate: "Yêu cầu xóa sau đồng bộ",
  update: "Sửa giao dịch",
  delete: "Xóa giao dịch",
  reloadServer: "Tải sổ mới",
  discard: "Bỏ yêu cầu",
  conflictNote: "Giao dịch trên máy chủ đã thay đổi. Tải sổ mới để xem bản mới nhất rồi tạo yêu cầu mới nếu cần.",
  rejectedNote: "Yêu cầu này không được máy chủ chấp nhận. Tải sổ mới để kiểm tra rồi thử lại nếu cần.",
  unknownTarget: "Mã giao dịch: không xác định",
  genericTarget: "Giao dịch trên máy chủ",
} as const;

const MUTATION_STATE_COPY: Record<string, string> = {
  pending: "Đang chờ gửi",
  sending: "Đang gửi",
  retryWait: "Sẽ thử lại",
  blockedAuth: "Tạm giữ do phiên đăng nhập thay đổi",
  conflict: "Xung đột phiên bản",
  rejected: "Máy chủ từ chối",
};

const VISIBLE_MUTATION_STATES: ReadonlySet<OfflineOutboxRow["state"]> = new Set([
  "pending",
  "sending",
  "retryWait",
  "blockedAuth",
  "conflict",
  "rejected",
]);

export type QuickAddQueueStatusProps = {
  snapshot: QuickAddQueueSnapshot;
  onRetry: () => void;
  /** Owner-bound outbox rows; defaults to none so the aggregate-only card is unchanged. */
  rows?: readonly OfflineOutboxRow[];
  onReloadServer?: () => void;
  onDiscard?: (rowId: string) => void;
  onCancelUnsentCreate?: (rowId: string) => void;
  onQueueDeleteAfterCreate?: (rowId: string) => void;
};

function shortTargetId(targetId: string): string {
  return targetId.length > 12 ? `${targetId.slice(0, 12)}…` : targetId;
}

function safeNote(body: Readonly<Record<string, unknown>>): string | null {
  return typeof body.note === "string" && body.note.trim() !== "" ? body.note.trim() : null;
}

/** Note, then amount for an update; a short target id for a delete. Never the wire body. */
function targetHint(row: OfflineOutboxRow): string {
  if (row.operation === "transaction.delete") {
    const targetId = typeof row.targetId === "string" ? row.targetId.trim() : "";
    return targetId === "" ? QUICK_ADD_MUTATION_COPY.unknownTarget : `Mã giao dịch: ${shortTargetId(targetId)}`;
  }
  const body = row.body ?? {};
  const note = safeNote(body);
  if (note) return `Ghi chú: ${note}`;
  const amount = body.amount;
  if (typeof amount === "number" && Number.isSafeInteger(amount) && amount > 0) return `Số tiền: ${formatVND(amount)}`;
  return QUICK_ADD_MUTATION_COPY.genericTarget;
}

function visibleIntentRows(snapshot: QuickAddQueueSnapshot, rows: readonly OfflineOutboxRow[]): OfflineOutboxRow[] {
  const ownerId = typeof snapshot.ownerId === "string" ? snapshot.ownerId.trim() : "";
  if (ownerId === "") return [];
  return rows.filter(
    (row) =>
      row.ownerId === ownerId &&
      (row.operation === "transaction.create" || row.operation === "transaction.update" || row.operation === "transaction.delete") &&
      VISIBLE_MUTATION_STATES.has(row.state),
  );
}

export function QuickAddQueueStatus({ snapshot, onRetry, rows, onReloadServer, onDiscard, onCancelUnsentCreate, onQueueDeleteAfterCreate }: QuickAddQueueStatusProps) {
  const mutationRows = visibleIntentRows(snapshot, rows ?? []);
  const hasProblem = snapshot.conflict > 0 || snapshot.rejected > 0 || snapshot.storageFailed;
  const visible = snapshot.storageFailed || snapshot.pending > 0 || snapshot.blockedAuth > 0 || snapshot.conflict > 0 || snapshot.rejected > 0 || mutationRows.length > 0;
  if (!visible) return null;

  const parts = [
    snapshot.pending > 0 ? QUICK_ADD_QUEUE_COPY.pending(snapshot.pending) : "",
    snapshot.blockedAuth > 0 ? QUICK_ADD_QUEUE_COPY.blocked(snapshot.blockedAuth) : "",
    snapshot.conflict > 0 ? QUICK_ADD_QUEUE_COPY.conflict(snapshot.conflict) : "",
    snapshot.rejected > 0 ? QUICK_ADD_QUEUE_COPY.rejected(snapshot.rejected) : "",
  ].filter(Boolean);

  return (
    <SurfaceCard padding="md" tone={hasProblem ? "danger" : "default"} role="status" aria-live="polite">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <Text weight="semibold">{QUICK_ADD_QUEUE_COPY.title}</Text>
          {snapshot.storageFailed ? <Text size="xs" tone="danger">{QUICK_ADD_QUEUE_COPY.storage}</Text> : null}
          {parts.length > 0 ? <Text size="xs" tone={hasProblem ? "danger" : "secondary"}>{parts.join(" · ")}</Text> : null}
          {snapshot.draining ? <Text size="xs" tone="secondary">{QUICK_ADD_QUEUE_COPY.draining}</Text> : null}
          <Text size="xs" tone={hasProblem ? "danger" : "muted"}>
            {snapshot.blockedAuth > 0
              ? QUICK_ADD_QUEUE_COPY.blockedNote
              : hasProblem
                ? QUICK_ADD_QUEUE_COPY.problemNote
                : QUICK_ADD_QUEUE_COPY.pendingNote}
          </Text>
        </div>
        {snapshot.pending > 0 || snapshot.blockedAuth > 0 ? (
          <BaseButton
            size="sm"
            variant="secondary"
            loading={snapshot.draining}
            disabled={snapshot.pending === 0 || snapshot.blockedAuth > 0}
            onClick={onRetry}
          >
            {QUICK_ADD_QUEUE_COPY.retry}
          </BaseButton>
        ) : null}
      </div>
      {mutationRows.length > 0 ? (
        <div className="mt-3 space-y-3">
          {mutationRows.map((row) => {
            const terminal = row.state === "conflict" || row.state === "rejected";
            const unsentCreate = row.operation === "transaction.create" &&
              (row.state === "pending" || row.state === "blockedAuth") &&
              row.attemptCount === 0 && row.leaseId === null && row.leaseExpiresAt === null;
            const clientId = row.operation === "transaction.create" && isCanonicalLowercaseUuid(row.body.id) ? row.body.id : null;
            const childWaiting = clientId !== null && (rows ?? []).some(candidate => candidate.ownerId === snapshot.ownerId && candidate.targetId === clientId && (candidate.operation === "transaction.update" || candidate.operation === "transaction.delete") && (candidate.state === "pending" || candidate.state === "sending" || candidate.state === "retryWait" || candidate.state === "blockedAuth"));
            const attemptedCreate = clientId !== null && row.attemptCount > 0 && !terminal && row.state !== "applied" && !childWaiting;
            return (
              <div key={row.rowId} className="space-y-1">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Text size="sm" weight="semibold">
                      {row.operation === "transaction.create" ? QUICK_ADD_MUTATION_COPY.create : row.operation === "transaction.update" ? QUICK_ADD_MUTATION_COPY.update : QUICK_ADD_MUTATION_COPY.delete}
                    </Text>
                    <Text size="xs" tone="secondary" className="truncate">{targetHint(row)}</Text>
                  </div>
                  <Text size="xs" tone={terminal ? "danger" : "secondary"} className="shrink-0">
                    {MUTATION_STATE_COPY[row.state]}
                  </Text>
                </div>
                {terminal ? (
                  <>
                    <Text size="xs" tone="secondary">
                      {row.state === "conflict" ? QUICK_ADD_MUTATION_COPY.conflictNote : QUICK_ADD_MUTATION_COPY.rejectedNote}
                    </Text>
                    <div className="flex flex-wrap gap-2">
                      <BaseButton size="sm" variant="secondary" disabled={!onReloadServer} onClick={() => onReloadServer?.()}>
                        {QUICK_ADD_MUTATION_COPY.reloadServer}
                      </BaseButton>
                      <BaseButton size="sm" variant="ghost" disabled={!onDiscard} onClick={() => onDiscard?.(row.rowId)}>
                        {QUICK_ADD_MUTATION_COPY.discard}
                      </BaseButton>
                    </div>
                  </>
                ) : null}
                {unsentCreate ? <BaseButton size="sm" variant="ghost" disabled={!onCancelUnsentCreate} onClick={() => onCancelUnsentCreate?.(row.rowId)}>{QUICK_ADD_MUTATION_COPY.cancelUnsentCreate}</BaseButton> : null}
                {attemptedCreate ? <BaseButton size="sm" variant="ghost" disabled={!onQueueDeleteAfterCreate} onClick={() => onQueueDeleteAfterCreate?.(row.rowId)}>{QUICK_ADD_MUTATION_COPY.queueDeleteAfterCreate}</BaseButton> : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </SurfaceCard>
  );
}
