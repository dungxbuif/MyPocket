import { apiRequest } from "./api";
import { getStoredToken, onSessionBoundary } from "./auth";

/**
 * Daily spending reminder — browser client for the owner-scoped Web Push
 * contract in backend/internal/controller/http/daily_reminder_handler.go and
 * backend/internal/usecase/daily_reminder.go.
 *
 * A reminder is only advertised as available when the server reports a
 * configured sender, operational delivery and a public VAPID key. Permission is
 * requested only from an explicit user click, and the owner preference is
 * enabled only after this browser's PushSubscription was registered
 * successfully server-side. Endpoint/key material is sent once to the server and
 * never stored, logged or cached here.
 *
 * Detail design: docs/work/tickets/WEB-DAILY-REMINDER-20261208-DETAIL_DESIGN.md
 * Page contract: docs/design/pages/account-settings/README.md
 */

export const DAILY_REMINDER_PATH = "/api/v1/notifications/daily-reminder";
export const WEB_PUSH_SUBSCRIPTIONS_PATH = "/api/v1/notifications/web-push-subscriptions";

export const DAILY_REMINDER_DEFAULT_MINUTE = 21 * 60;
export const DAILY_REMINDER_MINUTE_MAX = 1439;

export type DailyReminderCapability = {
  sender_configured: boolean;
  delivery_available: boolean;
  can_enable: boolean;
  operational: boolean;
  vapid_public_key?: string;
};

export type DailyReminderSubscriptionSummary = {
  id: string;
  endpoint_host: string;
  device_label: string;
  revoked_at?: string;
  created_at: string;
  updated_at: string;
};

export type DailyReminderStatus = {
  enabled: boolean;
  minute_of_day: number;
  timezone: string;
  subscriptions: DailyReminderSubscriptionSummary[];
  capability: DailyReminderCapability;
};

export type WebPushSubscriptionPayload = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  device_label?: string;
};

export type DailyReminderPreferenceInput = {
  enabled: boolean;
  minute_of_day: number;
};

export type WebPushRevocationResult = { revoked: number };

export type BrowserPushAvailability = {
  kind: "supported" | "denied" | "ios-not-installed" | "unsupported";
  permission: NotificationPermission | "unsupported";
  reason: "insecure-context" | "no-push-api" | null;
  isIOS: boolean;
  standalone: boolean;
};

export type PushEnvironmentInput = {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
  displayModeStandalone?: boolean;
  hasServiceWorker?: boolean;
  hasPushManager?: boolean;
  hasNotification?: boolean;
  isSecureContext?: boolean;
  permission?: NotificationPermission;
};

export type ReleaseBrowserPushResult = {
  remote: "deleted" | "skipped" | "failed";
  local: boolean;
};

export const REMINDER_COPY = {
  title: "Nhắc ghi chi tiêu hằng ngày",
  privacy: "Thông báo chỉ nhắc, không chứa số liệu.",
  timing: "Thông báo có thể đến trễ vài phút tùy mạng và thiết bị; MyPocket không bảo đảm đúng từng phút.",
  enabled: "Đã bật nhắc cho tài khoản này. Trình duyệt đã đăng ký sẽ nhận thông báo chung, không có số liệu.",
  saving: "Đang lưu…",
  enablePending: "Đang xin quyền và đăng ký trình duyệt nhận nhắc…",
  disablePending: "Đang tắt nhắc và thu hồi trình duyệt này…",
  enabledNotice: "Đã bật nhắc hằng ngày cho tài khoản này.",
  disabledNotice: "Đã tắt nhắc và thu hồi trình duyệt này.",
  disabledLocalOnly: "Đã tắt nhắc. Trình duyệt này đã hủy đăng ký cục bộ; máy chủ sẽ loại bỏ đăng ký khi gửi không thành công.",
  timeSaved: "Đã lưu giờ nhắc.",
  timeInvalid: "Chọn giờ hợp lệ (00:00–23:59).",
  permissionDenied: "Trình duyệt đang chặn thông báo cho trang này. Mở cài đặt trang (biểu tượng ổ khóa) để cho phép thông báo rồi tải lại.",
  iosHomeScreen: "Trên iPhone hoặc iPad, hãy thêm MyPocket vào Màn hình chính rồi mở từ biểu tượng đó để bật nhắc. Trong Safari, chạm nút Chia sẻ → Thêm vào Màn hình chính.",
  unsupported: "Trình duyệt này không hỗ trợ nhắc nền. Hãy dùng Chrome, Edge, Firefox hoặc Safari trên bản cài đặt.",
  insecure: "Trang cần chạy trên HTTPS để trình duyệt cho phép nhận nhắc.",
  serverUnavailable: "Máy chủ chưa sẵn sàng gửi nhắc nền. Chưa thể bật nhắc trên web.",
  loadFailed: "Không tải được cài đặt nhắc.",
  enableDenied: "Chưa được phép gửi thông báo, nên nhắc vẫn đang tắt.",
  enableFailed: "Không bật được nhắc. Kiểm tra kết nối rồi thử lại.",
  registerFailed: "Không đăng ký được trình duyệt nhận nhắc. Nhắc vẫn đang tắt.",
  enableAfterRegisterFailed: "Đã đăng ký trình duyệt nhưng chưa bật được nhắc. Thử lại để hoàn tất.",
  disableFailed: "Không tắt được nhắc. Kiểm tra kết nối rồi thử lại.",
  saveFailed: "Không lưu được giờ nhắc. Kiểm tra kết nối rồi thử lại.",
  revokeAllFailed: "Không thu hồi được đăng ký nhận nhắc. Kiểm tra kết nối rồi thử lại.",
  revokeAllDone: "Đã thu hồi tất cả trình duyệt nhận nhắc và tắt nhắc cho tài khoản này.",
  genericError: "Không xử lý được cài đặt nhắc. Kiểm tra kết nối rồi thử lại.",
} as const;

// --- Time helpers ---------------------------------------------------------

export function minuteToTimeValue(minute: number): string {
  const bounded = Number.isFinite(minute) ? Math.min(DAILY_REMINDER_MINUTE_MAX, Math.max(0, Math.trunc(minute))) : DAILY_REMINDER_DEFAULT_MINUTE;
  return `${String(Math.floor(bounded / 60)).padStart(2, "0")}:${String(bounded % 60).padStart(2, "0")}`;
}

export function timeValueToMinute(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

// --- Browser capability ---------------------------------------------------

function readNavigator(): Navigator | null {
  return typeof navigator === "undefined" ? null : navigator;
}

function readWindow(): (Window & typeof globalThis) | null {
  return typeof window === "undefined" ? null : window;
}

export function detectBrowserPushAvailability(input: PushEnvironmentInput = {}): BrowserPushAvailability {
  const nav = readNavigator();
  const win = readWindow();
  const userAgent = input.userAgent ?? (typeof nav?.userAgent === "string" ? nav.userAgent : "");
  const platform = input.platform ?? (typeof nav?.platform === "string" ? nav.platform : "");
  const maxTouchPoints = input.maxTouchPoints ?? (typeof nav?.maxTouchPoints === "number" ? nav.maxTouchPoints : 0);
  const standalone = (input.standalone ?? Boolean((nav as (Navigator & { standalone?: boolean }) | null)?.standalone)) || input.displayModeStandalone === true;
  const isIOS = /iPad|iPhone|iPod/.test(userAgent) || (platform === "MacIntel" && maxTouchPoints > 1);
  const secure = input.isSecureContext ?? (win !== null && typeof win.isSecureContext === "boolean" ? win.isSecureContext : true);
  const hasServiceWorker = input.hasServiceWorker ?? (nav !== null && "serviceWorker" in nav);
  const hasPushManager = input.hasPushManager ?? (win !== null && "PushManager" in win);
  const hasNotification = input.hasNotification ?? (win !== null && "Notification" in win);
  const permission = input.permission ?? (hasNotification && typeof Notification !== "undefined" ? Notification.permission : "unsupported");

  if (!secure) {
    return { kind: "unsupported", permission, reason: "insecure-context", isIOS, standalone };
  }
  if (isIOS && !standalone) {
    // Safari exposes Web Push only to Home Screen web apps; an ordinary tab
    // cannot request it, so the actionable step is installation first.
    return { kind: "ios-not-installed", permission, reason: null, isIOS, standalone };
  }
  if (!hasServiceWorker || !hasPushManager || !hasNotification) {
    return { kind: "unsupported", permission, reason: "no-push-api", isIOS, standalone };
  }
  if (permission === "denied") {
    return { kind: "denied", permission, reason: null, isIOS, standalone };
  }
  return { kind: "supported", permission, reason: null, isIOS, standalone };
}

export function availabilityMessage(availability: BrowserPushAvailability): string {
  switch (availability.kind) {
    case "ios-not-installed":
      return REMINDER_COPY.iosHomeScreen;
    case "denied":
      return REMINDER_COPY.permissionDenied;
    case "unsupported":
      return availability.reason === "insecure-context" ? REMINDER_COPY.insecure : REMINDER_COPY.unsupported;
    default:
      return "";
  }
}

/** Called directly inside the user's click handler so the browser keeps the gesture. */
export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (typeof Notification === "undefined") return "denied";
  if (Notification.permission !== "default") return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return "denied";
  }
}

// --- API ------------------------------------------------------------------

export function fetchDailyReminderStatus(token: string = getStoredToken(), signal?: AbortSignal): Promise<DailyReminderStatus> {
  return apiRequest<DailyReminderStatus>(DAILY_REMINDER_PATH, { signal }, token);
}

export function saveDailyReminderPreference(input: DailyReminderPreferenceInput, token: string = getStoredToken()): Promise<DailyReminderStatus> {
  return apiRequest<DailyReminderStatus>(DAILY_REMINDER_PATH, {
    method: "PUT",
    body: JSON.stringify(input),
  }, token);
}

export function registerWebPushSubscription(payload: WebPushSubscriptionPayload, token: string = getStoredToken()): Promise<DailyReminderSubscriptionSummary> {
  return apiRequest<DailyReminderSubscriptionSummary>(WEB_PUSH_SUBSCRIPTIONS_PATH, {
    method: "POST",
    body: JSON.stringify(payload),
  }, token);
}

export function revokeWebPushSubscription(id: string, token: string = getStoredToken(), signal?: AbortSignal): Promise<void> {
  return apiRequest<void>(`${WEB_PUSH_SUBSCRIPTIONS_PATH}/${encodeURIComponent(id)}`, { method: "DELETE", signal }, token);
}

export function revokeAllWebPushSubscriptions(token: string = getStoredToken()): Promise<WebPushRevocationResult> {
  return apiRequest<WebPushRevocationResult>(WEB_PUSH_SUBSCRIPTIONS_PATH, { method: "DELETE" }, token);
}

// --- Push subscription helpers -------------------------------------------

/** Web Push wants the URL-safe base64 VAPID key decoded into raw bytes. */
export function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

async function getPushRegistration(): Promise<ServiceWorkerRegistration | null> {
  const nav = readNavigator();
  if (!nav || !("serviceWorker" in nav) || !nav.serviceWorker) return null;
  if (typeof nav.serviceWorker.getRegistration === "function") {
    try {
      return (await nav.serviceWorker.getRegistration()) ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function getExistingPushSubscription(): Promise<PushSubscription | null> {
  const registration = await getPushRegistration();
  if (!registration?.pushManager) return null;
  try {
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function subscribeToWebPush(vapidPublicKey: string): Promise<PushSubscription> {
  const nav = readNavigator();
  if (!nav || !("serviceWorker" in nav) || !nav.serviceWorker) throw new Error("push-unsupported");
  const registration = await nav.serviceWorker.ready;
  if (!registration?.pushManager) throw new Error("push-unsupported");
  const existing = await registration.pushManager.getSubscription();
  if (existing) return existing;
  const applicationServerKey = urlBase64ToUint8Array(vapidPublicKey) as BufferSource;
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
}

export function serializePushSubscription(subscription: PushSubscription, deviceLabel = "Web browser"): WebPushSubscriptionPayload {
  const json = typeof subscription.toJSON === "function" ? subscription.toJSON() : null;
  const endpoint = json?.endpoint ?? subscription.endpoint;
  const p256dh = json?.keys?.p256dh ?? subscription.getKey?.("p256dh");
  const auth = json?.keys?.auth ?? subscription.getKey?.("auth");
  const p256dhValue = typeof p256dh === "string" ? p256dh : p256dh ? base64FromBytes(p256dh) : "";
  const authValue = typeof auth === "string" ? auth : auth ? base64FromBytes(auth) : "";
  if (!endpoint || !p256dhValue || !authValue) throw new Error("push-subscription-invalid");
  return { endpoint, keys: { p256dh: p256dhValue, auth: authValue }, device_label: deviceLabel };
}

function base64FromBytes(value: ArrayBuffer | Uint8Array): string {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export async function unsubscribeBrowserPush(): Promise<boolean> {
  const subscription = await getExistingPushSubscription();
  if (!subscription) return false;
  try {
    return await subscription.unsubscribe();
  } catch {
    return false;
  }
}

// --- Registration memory + auth boundary ---------------------------------

/**
 * The browser is device-scoped while the preference is owner-scoped. Only the
 * opaque server subscription id for the owner that registered this browser is
 * remembered, in memory, for the current page lifetime. Endpoint and keys are
 * never retained here.
 */
let activeRegistration: { ownerID: string; subscriptionID: string } | null = null;

export function rememberWebPushRegistration(ownerID: string, subscriptionID: string): void {
  activeRegistration = { ownerID, subscriptionID };
}

export function forgetWebPushRegistration(): void {
  activeRegistration = null;
}

export function currentWebPushRegistration(): { ownerID: string; subscriptionID: string } | null {
  return activeRegistration;
}

/**
 * Signs a browser out of push for an owner. Remote deletion needs the captured
 * pre-logout token; when the id is not known (page reloaded before enabling) the
 * browser still unsubscribes locally and the server retires the row on a failed
 * send. This is deliberately idempotent for both logout and owner switch. The
 * optional signal lets the explicit logout bound cancel a slow DELETE while the
 * local unsubscribe below still runs.
 */
export async function releaseBrowserPush(ownerID: string, token: string, revokeRemote: boolean, signal?: AbortSignal): Promise<ReleaseBrowserPushResult> {
  const registration = activeRegistration;
  const matching = registration && registration.ownerID === ownerID ? registration : null;
  if (registration && !matching) return { remote: "skipped", local: false };
  if (matching) activeRegistration = null;
  // Local cleanup must start before a slow or offline server DELETE. A logout
  // can reach its three-second bound while network work is still settling.
  const localCleanup = unsubscribeBrowserPush();
  let remote: ReleaseBrowserPushResult["remote"] = "skipped";
  if (revokeRemote && matching && token) {
    try {
      await revokeWebPushSubscription(matching.subscriptionID, token, signal);
      remote = "deleted";
    } catch {
      remote = "failed";
    }
  }
  const local = await localCleanup;
  return { remote, local };
}

let sessionBoundaryInstalled = false;

/** Registered once at app boot so logout/owner switch always fences this browser. */
export function installDailyReminderSessionBoundary(): void {
  if (sessionBoundaryInstalled) return;
  sessionBoundaryInstalled = true;
  // Returning the promise lets `logoutSession` await (and bound) the remote
  // revoke. Owner switches ignore the return value and stay fire-and-forget.
  onSessionBoundary((event) => releaseBrowserPush(event.previousOwnerID, event.token, true, event.signal).catch(() => undefined));
}

// --- Error copy -----------------------------------------------------------

export function dailyReminderErrorCode(error: unknown): string {
  const payload = (error as { payload?: { code?: unknown } } | null)?.payload;
  return typeof payload?.code === "string" ? payload.code : "";
}

export function dailyReminderErrorCopy(error: unknown, fallback: string = REMINDER_COPY.genericError): string {
  switch (dailyReminderErrorCode(error)) {
    case "DAILY_REMINDER_SENDER_NOT_CONFIGURED":
    case "DAILY_REMINDER_DELIVERY_UNAVAILABLE":
      return REMINDER_COPY.serverUnavailable;
    case "DAILY_REMINDER_SUBSCRIPTION_REQUIRED":
      return REMINDER_COPY.registerFailed;
    case "WEB_PUSH_ENDPOINT_INVALID":
    case "WEB_PUSH_SUBSCRIPTION_INVALID":
      return REMINDER_COPY.registerFailed;
    case "DAILY_REMINDER_INVALID":
      return REMINDER_COPY.timeInvalid;
    default:
      return fallback;
  }
}
