import { useCallback, useEffect, useReducer, useRef } from "react";
import { Bell, BellRing, Check } from "lucide-react";
import { BaseButton } from "../atoms/BaseButton";
import { Divider } from "../atoms/Divider";
import { IconBadge } from "../atoms/IconBadge";
import { IconButton } from "../atoms/IconButton";
import { SectionTitle } from "../atoms/SectionTitle";
import { StatusBadge } from "../atoms/StatusBadge";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { ScreenHeader } from "../molecules/ScreenHeader";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import {
  fetchNotifications,
  isNotificationUnread,
  markNotificationRead,
  notificationDate,
  notificationSectionTitle,
  NotificationRequestGate,
  splitNotifications,
  type Notification,
} from "../../services/notifications";

const LOAD_ERROR = "Không thể tải thông báo.";
const MARK_READ_ERROR = "Không thể cập nhật thông báo.";

export type NotificationInboxState = { items: Notification[]; loading: boolean; error: string };

export type NotificationInboxAction =
  | { type: "reset" }
  | { type: "loading" }
  | { type: "loaded"; items: Notification[] }
  | { type: "failed"; message: string }
  | { type: "read"; id: string; readAt: string }
  | { type: "unread"; id: string; message: string };

export function initialNotificationInbox(): NotificationInboxState {
  return { items: [], loading: true, error: "" };
}

/**
 * View-state contract for the inbox. `reset` clears every previous-owner row
 * before the next load resolves; `unread` is the optimistic mark-read rollback
 * for one row only, so a failure never drops rows that arrived meanwhile.
 */
export function notificationInboxReducer(state: NotificationInboxState, action: NotificationInboxAction): NotificationInboxState {
  switch (action.type) {
    case "reset":
      return { items: [], loading: true, error: "" };
    case "loading":
      return { ...state, loading: true, error: "" };
    case "loaded":
      return { items: action.items, loading: false, error: "" };
    case "failed":
      return { ...state, loading: false, error: action.message };
    case "read":
      return { ...state, error: "", items: state.items.map(item => (item.id === action.id ? { ...item, read_at: action.readAt } : item)) };
    case "unread":
      return { ...state, error: action.message, items: state.items.map(item => (item.id === action.id ? { ...item, read_at: null } : item)) };
    default:
      return state;
  }
}

export function NotificationsPanel({ ownerID = "", refreshKey = 0 }: { ownerID?: string; refreshKey?: number }) {
  const timezone = useAccountTimezone();
  const [state, dispatch] = useReducer(notificationInboxReducer, undefined, initialNotificationInbox);
  const gateRef = useRef<NotificationRequestGate | null>(null);
  if (gateRef.current === null) gateRef.current = new NotificationRequestGate(ownerID);
  const ownerRef = useRef(ownerID);
  const stateOwnerRef = useRef(ownerID);
  // Monotonic counters fenced per owner switch. `generationRef` invalidates any
  // asynchronous completion owned by a previous account; `requestRef` also
  // rejects slower same-owner reads when a newer load has started.
  const generationRef = useRef(0);
  const requestRef = useRef(0);

  // Render-synchronous owner gate. The reducer may still hold the previous
  // owner's rows when the owner prop changes; this commit must paint a fresh
  // loading inbox (no rows, no mark-read action) before passive effects run.
  // The refs are fenced now so a late previous-owner response is already stale
  // by the time it resolves, even if it lands before the effect below.
  const ownerChanged = stateOwnerRef.current !== ownerID;
  if (ownerChanged) {
    ownerRef.current = ownerID;
    generationRef.current += 1;
    requestRef.current += 1;
  }
  const visible = ownerChanged ? initialNotificationInbox() : state;

  const load = useCallback(async () => {
    const owner = ownerRef.current;
    const generation = generationRef.current;
    const request = ++requestRef.current;
    const gate = gateRef.current as NotificationRequestGate;
    const key = gate.start(owner);
    const isCurrent = () =>
      generation === generationRef.current &&
      request === requestRef.current &&
      key.ownerID === ownerRef.current &&
      gate.accepts(key);
    dispatch({ type: "loading" });
    try {
      const items = await fetchNotifications();
      if (!isCurrent()) return;
      dispatch({ type: "loaded", items });
    } catch {
      if (!isCurrent()) return;
      dispatch({ type: "failed", message: LOAD_ERROR });
    }
  }, []);

  useEffect(() => {
    if (stateOwnerRef.current !== ownerID) {
      stateOwnerRef.current = ownerID;
      dispatch({ type: "reset" });
    }
    void load();
  }, [ownerID, refreshKey, load]);

  const markRead = async (item: Notification) => {
    if (!isNotificationUnread(item)) return;
    const owner = ownerRef.current;
    const generation = generationRef.current;
    // Never act on a row that belongs to a different owner than this commit.
    if (stateOwnerRef.current !== owner) return;
    dispatch({ type: "read", id: item.id, readAt: new Date().toISOString() });
    try {
      await markNotificationRead(item.id);
    } catch {
      // A completion from before an owner switch must not roll back, paint an
      // error, or otherwise mutate the next owner's inbox.
      if (owner !== ownerRef.current || generation !== generationRef.current || stateOwnerRef.current !== owner) return;
      dispatch({ type: "unread", id: item.id, message: MARK_READ_ERROR });
    }
  };

  const { unread, read } = splitNotifications(visible.items);
  const hasItems = visible.items.length > 0;

  return (
    <div className="space-y-3">
      <ScreenHeader title="Thông báo" action={<BaseButton variant="chip" size="sm" onClick={() => void load()} disabled={visible.loading}>Làm mới</BaseButton>} />
      {visible.loading && !hasItems ? <NotificationsLoadingState /> : null}
      {visible.error && hasItems ? <StatusMessage tone="danger">{visible.error}</StatusMessage> : null}
      {!visible.loading && visible.error && !hasItems ? <NotificationsErrorState message={visible.error} onRetry={() => void load()} /> : null}
      {!visible.loading && !visible.error && !hasItems ? <NotificationsEmptyState /> : null}
      {hasItems ? (
        <div className="space-y-4">
          {unread.length > 0 ? <NotificationsSection title={notificationSectionTitle(true, unread.length)} items={unread} timezone={timezone} onMarkRead={markRead} /> : null}
          {read.length > 0 ? <NotificationsSection title={notificationSectionTitle(false, read.length)} items={read} timezone={timezone} onMarkRead={markRead} /> : null}
        </div>
      ) : null}
    </div>
  );
}

export function NotificationsLoadingState() {
  return <StatusMessage>Đang tải thông báo...</StatusMessage>;
}

export function NotificationsEmptyState() {
  return (
    <SurfaceCard padding="md">
      <Text weight="bold">Chưa có thông báo</Text>
      <Text tone="secondary" className="mt-1">Thông báo trong ứng dụng sẽ xuất hiện tại đây.</Text>
    </SurfaceCard>
  );
}

export function NotificationsErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <SurfaceCard padding="md" tone="danger" role="alert">
      <Text weight="bold" tone="danger">Không tải được thông báo</Text>
      <Text tone="danger" className="mt-1">{message}</Text>
      <BaseButton variant="outline" size="sm" className="mt-3" onClick={onRetry}>Thử lại</BaseButton>
    </SurfaceCard>
  );
}

export function NotificationsSection({ title, items, timezone, onMarkRead }: { title: string; items: Notification[]; timezone: string; onMarkRead: (item: Notification) => void }) {
  return (
    <section aria-label={title} className="space-y-2">
      <SectionTitle title={title} />
      <SurfaceCard padding="none">
        {items.map((item, index) => (
          <div key={item.id}>
            {index > 0 ? <Divider /> : null}
            <NotificationRow item={item} timezone={timezone} onMarkRead={onMarkRead} />
          </div>
        ))}
      </SurfaceCard>
    </section>
  );
}

export function NotificationRow({ item, timezone, onMarkRead }: { item: Notification; timezone: string; onMarkRead: (item: Notification) => void }) {
  const unread = isNotificationUnread(item);
  return (
    <div className="flex items-start gap-3 p-4">
      <IconBadge icon={unread ? BellRing : Bell} size="sm" tone={unread ? "categoryIncome" : "neutral"} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Text weight="semibold" className="break-words">{item.title}</Text>
          {unread ? <StatusBadge label="Mới" tone="success" /> : null}
        </div>
        <Text tone="secondary" className="break-words">{item.body}</Text>
        <Text size="xs" tone="secondary">{notificationDate(item.created_at, timezone)}</Text>
      </div>
      {unread ? (
        <IconButton label="Đánh dấu đã đọc" variant="bare" onClick={() => onMarkRead(item)}>
          <Check size={18} />
        </IconButton>
      ) : null}
    </div>
  );
}
