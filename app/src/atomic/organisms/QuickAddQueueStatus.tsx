import { BaseButton } from "../atoms/BaseButton";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import type { QuickAddQueueSnapshot } from "../../services/quickAddQueueLifecycle";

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

export function QuickAddQueueStatus({ snapshot, onRetry }: { snapshot: QuickAddQueueSnapshot; onRetry: () => void }) {
  const hasProblem = snapshot.conflict > 0 || snapshot.rejected > 0 || snapshot.storageFailed;
  const visible = snapshot.storageFailed || snapshot.pending > 0 || snapshot.blockedAuth > 0 || snapshot.conflict > 0 || snapshot.rejected > 0;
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
    </SurfaceCard>
  );
}
