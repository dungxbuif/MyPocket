import { dateKeyAt } from "./accountTime";
import { apiRequest } from "./api";
import { getStoredToken } from "./auth";

/**
 * Owner-scoped in-app notification client mirroring the native FinanceAPI
 * notification methods and the Go handler contract in
 * backend/internal/controller/http/notification_handler.go.
 *
 * This module is deliberately inbox-only: it never registers or revokes a
 * provider push token and makes no APNs delivery claim.
 */

export type Notification = {
  id: string;
  owner_id?: string;
  kind: string;
  title: string;
  body: string;
  /** `null`/missing means unread; the server stamps an instant on mark-read. */
  read_at?: string | null;
  created_at: string;
};

export const NOTIFICATIONS_API_PATH = "/api/v1/notifications";

export function notificationReadPath(id: string): string {
  return `${NOTIFICATIONS_API_PATH}/${encodeURIComponent(id)}/read`;
}

export function fetchNotifications(): Promise<Notification[]> {
  return apiRequest<Notification[]>(NOTIFICATIONS_API_PATH, {}, getStoredToken());
}

/** The server treats an already-read row as success, so retries are safe. */
export function markNotificationRead(id: string): Promise<void> {
  return apiRequest<void>(notificationReadPath(id), { method: "POST" }, getStoredToken());
}

// --- Pure helpers (shared by the panel and focused tests) ---

export function isNotificationUnread(item: Pick<Notification, "read_at">): boolean {
  return item.read_at === undefined || item.read_at === null || item.read_at === "";
}

/** Server order is authoritative; sections only partition it, never re-sort. */
export function splitNotifications(items: Notification[]): { unread: Notification[]; read: Notification[] } {
  const unread: Notification[] = [];
  const read: Notification[] = [];
  for (const item of items) {
    if (isNotificationUnread(item)) unread.push(item);
    else read.push(item);
  }
  return { unread, read };
}

export function notificationSectionTitle(unread: boolean, count: number): string {
  return `${unread ? "Chưa đọc" : "Đã đọc"} · ${count}`;
}

/**
 * The native inbox prints `MPFormat.shortDate`, i.e. `dd/MM/yyyy` in the
 * account timezone. An unparseable instant falls back to the raw value rather
 * than claiming a date.
 */
export function notificationDate(createdAt: string, timezone: string): string {
  const key = dateKeyAt(createdAt, timezone);
  if (!key) return createdAt;
  const [year, month, day] = key.split("-");
  return `${day}/${month}/${year}`;
}

export type NotificationRequestKey = { ownerID: string; generation: number };

/**
 * Owner generation gate for list reads. `start` resets the generation whenever
 * the owner changes, and `accepts` rejects every response that is not the
 * newest request for the current owner. A response from an abandoned owner
 * switch or a slower earlier refresh therefore never paints.
 */
export class NotificationRequestGate {
  private ownerID: string;
  private generation = 0;

  constructor(ownerID = "") {
    this.ownerID = ownerID;
  }

  start(ownerID: string): NotificationRequestKey {
    if (ownerID !== this.ownerID) {
      this.ownerID = ownerID;
      this.generation = 0;
    }
    this.generation += 1;
    return { ownerID, generation: this.generation };
  }

  accepts(key: NotificationRequestKey): boolean {
    return key.ownerID === this.ownerID && key.generation === this.generation;
  }
}
