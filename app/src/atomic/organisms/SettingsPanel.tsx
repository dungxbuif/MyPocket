import { useCallback, useEffect, useRef, useState } from "react";
import { BaseButton } from "../atoms/BaseButton";
import { BaseModal } from "../atoms/BaseModal";
import { BaseSwitch } from "../atoms/BaseSwitch";
import { BaseTextInput, FormField } from "../atoms/FormField";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { ScreenHeader } from "../molecules/ScreenHeader";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { getStoredToken } from "../../services/auth";
import {
  DAILY_REMINDER_DEFAULT_MINUTE,
  REMINDER_COPY,
  availabilityMessage,
  detectBrowserPushAvailability,
  dailyReminderErrorCopy,
  fetchDailyReminderStatus,
  forgetWebPushRegistration,
  minuteToTimeValue,
  registerWebPushSubscription,
  releaseBrowserPush,
  rememberWebPushRegistration,
  requestNotificationPermission,
  revokeAllWebPushSubscriptions,
  saveDailyReminderPreference,
  serializePushSubscription,
  subscribeToWebPush,
  timeValueToMinute,
  unsubscribeBrowserPush,
  type BrowserPushAvailability,
  type DailyReminderStatus,
} from "../../services/dailyReminder";
import { exportOwnerTransactionsCSV } from "../../services/settingsExport";

/**
 * Web port of the native `SettingsView`
 * (mobile-ios SecondaryFeatureViews.swift): on-demand CSV export of the
 * whole owner ledger plus the Web Push daily reminder. Page contract:
 * docs/design/pages/account-settings/README.md. This organism owns state,
 * orchestration and composition; every visual is a shared base.
 *
 * The CSV is transient: never cached between clicks, never persisted to any
 * storage, and an owner switch aborts the in-flight fetch and discards the
 * response so a previous owner's file can never download. The reminder card is
 * capability-gated: it exposes no active switch unless the server advertises an
 * operational sender and this browser can request push permission.
 */

export const SETTINGS_EXPORT_ERROR = "Không tạo được tệp CSV. Cần kết nối mạng.";
export const SETTINGS_EXPORT_EMPTY = "Chưa có giao dịch để xuất.";
export const SETTINGS_EXPORT_SUCCESS_PREFIX = "Đã tạo";
export const SETTINGS_EXPORT_SUCCESS_SUFFIX = "dòng.";

type ExportResult =
  | { kind: "success"; rowCount: number }
  | { kind: "empty" }
  | { kind: "error" };

type ReminderPhase = "loading" | "ready" | "error";
type ReminderBusy = "enable" | "disable" | "save" | "revoke-all" | null;
type ReminderNotice = { tone: "muted" | "danger"; text: string } | null;

function reminderToggleAvailable(
  status: DailyReminderStatus | null,
  availability: BrowserPushAvailability,
): boolean {
  return Boolean(
    status
    && availability.kind === "supported"
    && status.capability.sender_configured
    && status.capability.delivery_available
    && (status.capability.vapid_public_key ?? "").trim(),
  );
}

export function SettingsDailyReminderCard({ ownerID, refreshKey = 0 }: { ownerID: string; refreshKey?: number }) {
  const accountTimezone = useAccountTimezone();
  const [availability, setAvailability] = useState<BrowserPushAvailability>(() => detectBrowserPushAvailability());
  const [phase, setPhase] = useState<ReminderPhase>("loading");
  const [status, setStatus] = useState<DailyReminderStatus | null>(null);
  const [busy, setBusy] = useState<ReminderBusy>(null);
  const [notice, setNotice] = useState<ReminderNotice>(null);
  const [timeValue, setTimeValue] = useState(() => minuteToTimeValue(DAILY_REMINDER_DEFAULT_MINUTE));
  const [confirmRevokeAll, setConfirmRevokeAll] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  // Owner + generation fencing mirrors the Settings CSV contract: an owner
  // switch invalidates in-flight reads and resets every transient status so a
  // previous owner's preference, subscription or error can never paint.
  const ownerRef = useRef(ownerID);
  const previousOwnerRef = useRef(ownerID);
  const generationRef = useRef(0);
  const loadControllerRef = useRef<AbortController | null>(null);

  const isCurrent = useCallback((generation: number, owner: string): boolean => (
    generationRef.current === generation && ownerRef.current === owner
  ), []);

  useEffect(() => {
    const ownerChanged = ownerRef.current !== ownerID;
    previousOwnerRef.current = ownerRef.current;
    ownerRef.current = ownerID;
    if (ownerChanged) {
      generationRef.current += 1;
      loadControllerRef.current?.abort();
      loadControllerRef.current = null;
      setStatus(null);
      setNotice(null);
      setBusy(null);
      setPhase("loading");
      setTimeValue(minuteToTimeValue(DAILY_REMINDER_DEFAULT_MINUTE));
      setConfirmRevokeAll(false);
      // A prop-only owner change that did not pass through the auth boundary
      // still must not let the old owner keep receiving on this browser.
      void releaseBrowserPush(previousOwnerRef.current, "", false).catch(() => undefined);
    }

    const generation = ++generationRef.current;
    const controller = new AbortController();
    loadControllerRef.current = controller;
    setPhase((current) => (current === "ready" ? "ready" : "loading"));
    void (async () => {
      try {
        const next = await fetchDailyReminderStatus(getStoredToken(), controller.signal);
        if (!isCurrent(generation, ownerID) || controller.signal.aborted) return;
        setStatus(next);
        setTimeValue(minuteToTimeValue(next.minute_of_day));
        setPhase("ready");
        setAvailability(detectBrowserPushAvailability());
      } catch {
        if (!isCurrent(generation, ownerID) || controller.signal.aborted) return;
        setPhase("error");
      }
    })();
    return () => controller.abort();
  }, [ownerID, refreshKey, refreshTick, isCurrent]);

  const currentMinute = timeValueToMinute(timeValue) ?? status?.minute_of_day ?? DAILY_REMINDER_DEFAULT_MINUTE;

  const enableReminder = useCallback(async () => {
    if (!status || busy) return;
    const generation = generationRef.current;
    setBusy("enable");
    setNotice(null);
    let subscription: PushSubscription | null = null;
    let registered = false;
    try {
      const environment = detectBrowserPushAvailability();
      setAvailability(environment);
      if (environment.kind !== "supported") {
        setNotice({ tone: "danger", text: availabilityMessage(environment) });
        return;
      }
      // Permission must be requested directly from this click, before any
      // network await, or the browser drops the user gesture.
      const permission = await requestNotificationPermission();
      setAvailability(detectBrowserPushAvailability());
      if (permission !== "granted") {
        setNotice({ tone: "danger", text: REMINDER_COPY.enableDenied });
        return;
      }
      const vapidPublicKey = (status.capability.vapid_public_key ?? "").trim();
      if (!vapidPublicKey) {
        setNotice({ tone: "danger", text: REMINDER_COPY.serverUnavailable });
        return;
      }
      subscription = await subscribeToWebPush(vapidPublicKey);
      const summary = await registerWebPushSubscription(
        serializePushSubscription(subscription),
        getStoredToken(),
      );
      registered = true;
      if (!isCurrent(generation, ownerID)) {
        await subscription.unsubscribe().catch(() => undefined);
        return;
      }
      rememberWebPushRegistration(ownerID, summary.id);
      const updated = await saveDailyReminderPreference(
        { enabled: true, minute_of_day: currentMinute },
        getStoredToken(),
      );
      if (!isCurrent(generation, ownerID)) return;
      setStatus(updated);
      setTimeValue(minuteToTimeValue(updated.minute_of_day));
      setAvailability(detectBrowserPushAvailability());
      setNotice({ tone: "muted", text: REMINDER_COPY.enabledNotice });
    } catch (error) {
      if (!registered && subscription) {
        // Never leave an orphan browser subscription the server does not know.
        await subscription.unsubscribe().catch(() => undefined);
      }
      if (!isCurrent(generation, ownerID)) return;
      setAvailability(detectBrowserPushAvailability());
      const fallback = registered ? REMINDER_COPY.enableAfterRegisterFailed : REMINDER_COPY.registerFailed;
      setNotice({ tone: "danger", text: dailyReminderErrorCopy(error, fallback) });
    } finally {
      if (isCurrent(generation, ownerID)) setBusy(null);
    }
  }, [busy, currentMinute, isCurrent, ownerID, status]);

  const disableReminder = useCallback(async () => {
    if (!status || busy) return;
    const generation = generationRef.current;
    setBusy("disable");
    setNotice(null);
    try {
      // Disable the owner preference first: if this fails, the server may still
      // send, so the switch must stay on and the browser keeps its subscription.
      const updated = await saveDailyReminderPreference(
        { enabled: false, minute_of_day: currentMinute },
        getStoredToken(),
      );
      if (!isCurrent(generation, ownerID)) return;
      setStatus(updated);
      const release = await releaseBrowserPush(ownerID, getStoredToken(), true);
      if (!isCurrent(generation, ownerID)) return;
      setNotice({
        tone: "muted",
        text: release.remote === "deleted" ? REMINDER_COPY.disabledNotice : REMINDER_COPY.disabledLocalOnly,
      });
    } catch (error) {
      if (!isCurrent(generation, ownerID)) return;
      setNotice({ tone: "danger", text: dailyReminderErrorCopy(error, REMINDER_COPY.disableFailed) });
    } finally {
      if (isCurrent(generation, ownerID)) setBusy(null);
    }
  }, [busy, currentMinute, isCurrent, ownerID, status]);

  const saveTime = useCallback(async () => {
    if (!status || busy) return;
    const minute = timeValueToMinute(timeValue);
    if (minute === null) {
      setNotice({ tone: "danger", text: REMINDER_COPY.timeInvalid });
      return;
    }
    const generation = generationRef.current;
    setBusy("save");
    setNotice(null);
    try {
      const updated = await saveDailyReminderPreference(
        { enabled: status.enabled, minute_of_day: minute },
        getStoredToken(),
      );
      if (!isCurrent(generation, ownerID)) return;
      setStatus(updated);
      setTimeValue(minuteToTimeValue(updated.minute_of_day));
      setNotice({ tone: "muted", text: REMINDER_COPY.timeSaved });
    } catch (error) {
      if (!isCurrent(generation, ownerID)) return;
      setNotice({ tone: "danger", text: dailyReminderErrorCopy(error, REMINDER_COPY.saveFailed) });
    } finally {
      if (isCurrent(generation, ownerID)) setBusy(null);
    }
  }, [busy, isCurrent, ownerID, status, timeValue]);

  const revokeAll = useCallback(async () => {
    if (busy) return;
    const generation = generationRef.current;
    setConfirmRevokeAll(false);
    setBusy("revoke-all");
    setNotice(null);
    const token = getStoredToken();
    try {
      await revokeAllWebPushSubscriptions(token);
      if (!isCurrent(generation, ownerID)) return;
      forgetWebPushRegistration();
      await unsubscribeBrowserPush().catch(() => false);
      if (!isCurrent(generation, ownerID)) return;
      const next = await fetchDailyReminderStatus(getStoredToken());
      if (!isCurrent(generation, ownerID)) return;
      setStatus(next);
      setTimeValue(minuteToTimeValue(next.minute_of_day));
      setPhase("ready");
      setNotice({ tone: "muted", text: REMINDER_COPY.revokeAllDone });
    } catch (error) {
      if (!isCurrent(generation, ownerID)) return;
      setNotice({ tone: "danger", text: dailyReminderErrorCopy(error, REMINDER_COPY.revokeAllFailed) });
    } finally {
      if (isCurrent(generation, ownerID)) setBusy(null);
    }
  }, [busy, isCurrent, ownerID]);

  const retryLoad = useCallback(() => {
    setNotice(null);
    setPhase("loading");
    generationRef.current += 1;
    loadControllerRef.current?.abort();
    // Re-run the mount effect by resetting through a synthetic refresh. The
    // effect owns the actual request; this path is only for the error state.
    setRefreshTick((value) => value + 1);
  }, []);

  const toggleAvailable = reminderToggleAvailable(status, availability);
  const accountZone = status?.timezone || accountTimezone;
  const subscriptionCount = status?.subscriptions.length ?? 0;

  return (
    <SurfaceCard padding="md" className="space-y-3">
      <Text weight="semibold">{REMINDER_COPY.title}</Text>
      <Text size="sm" tone="secondary">{REMINDER_COPY.privacy}</Text>

      {phase === "loading" ? (
        <Text size="sm" tone="secondary">Đang tải cài đặt nhắc…</Text>
      ) : phase === "error" ? (
        <div className="space-y-3">
          <StatusMessage tone="danger">{REMINDER_COPY.loadFailed}</StatusMessage>
          <BaseButton variant="ghost" onClick={retryLoad}>Thử lại</BaseButton>
        </div>
      ) : (
        <>
          {availability.kind !== "supported" ? (
            <div className="space-y-3">
              <Text size="sm" tone="secondary">{availabilityMessage(availability)}</Text>
              {status?.enabled ? (
                <div className="space-y-2">
                  <Text size="sm" tone="secondary">Nhắc đang bật cho tài khoản này nhưng trình duyệt này không nhận được.</Text>
                  <BaseButton variant="ghost" loading={busy === "disable"} loadingLabel="Đang tắt…" onClick={() => void disableReminder()}>Tắt nhắc cho tài khoản</BaseButton>
                </div>
              ) : null}
            </div>
          ) : !toggleAvailable ? (
            <div className="space-y-3">
              <Text size="sm" tone="secondary">{REMINDER_COPY.serverUnavailable}</Text>
              <BaseButton variant="ghost" onClick={retryLoad}>Kiểm tra lại</BaseButton>
            </div>
          ) : (
            <div className="space-y-3">
              <BaseSwitch
                label="Bật nhắc ghi chi tiêu hằng ngày"
                checked={status?.enabled ?? false}
                disabled={busy !== null}
                onChange={(event) => { void (event.target.checked ? enableReminder() : disableReminder()); }}
              />
              <FormField label={`Giờ gửi theo múi giờ tài khoản (${accountZone})`}>
                <BaseTextInput
                  type="time"
                  aria-label="Giờ gửi nhắc"
                  value={timeValue}
                  disabled={busy === "enable" || busy === "disable" || busy === "revoke-all"}
                  onChange={(event) => setTimeValue(event.target.value)}
                />
              </FormField>
              <div>
                <BaseButton variant="secondary" loading={busy === "save"} loadingLabel={REMINDER_COPY.saving} onClick={() => void saveTime()}>Lưu giờ</BaseButton>
              </div>
              <Text size="sm" tone="secondary">{REMINDER_COPY.timing}</Text>
              <Text size="sm" tone="secondary">
                {status?.enabled
                  ? `Đang bật cho tài khoản này. ${subscriptionCount} trình duyệt đã đăng ký nhận nhắc.`
                  : "Đang tắt."}
              </Text>
              <Text size="sm" tone="secondary">Đăng xuất ở thiết bị khác không thu hồi đăng ký nhận nhắc trên trình duyệt này; dùng “Thu hồi tất cả trình duyệt” khi cần tắt nhắc trên mọi thiết bị.</Text>
              {busy === "enable" ? <Text size="sm" tone="secondary">{REMINDER_COPY.enablePending}</Text> : null}
              {busy === "disable" ? <Text size="sm" tone="secondary">{REMINDER_COPY.disablePending}</Text> : null}
              <div>
                <BaseButton variant="ghost" disabled={busy !== null} onClick={() => setConfirmRevokeAll(true)}>Thu hồi tất cả trình duyệt…</BaseButton>
              </div>
            </div>
          )}

          {notice ? <StatusMessage tone={notice.tone === "danger" ? "danger" : "muted"}>{notice.text}</StatusMessage> : null}
        </>
      )}

      {confirmRevokeAll ? (
        <BaseModal label="Thu hồi tất cả đăng ký nhận nhắc" onClose={() => setConfirmRevokeAll(false)}>
          <div className="space-y-3">
            <Text weight="semibold">Thu hồi tất cả đăng ký nhận nhắc?</Text>
            <Text size="sm" tone="secondary">Mọi trình duyệt sẽ ngừng nhận nhắc và nhắc hằng ngày sẽ tắt cho tài khoản này.</Text>
            <div className="flex justify-end gap-2">
              <BaseButton variant="ghost" onClick={() => setConfirmRevokeAll(false)}>Hủy</BaseButton>
              <BaseButton variant="danger" loading={busy === "revoke-all"} onClick={() => void revokeAll()}>Thu hồi</BaseButton>
            </div>
          </div>
        </BaseModal>
      ) : null}
    </SurfaceCard>
  );
}

export function SettingsExportCard({
  onExport,
  exporting = false,
  result = null,
  onRetry,
}: {
  onExport: () => void;
  exporting?: boolean;
  result?: ExportResult | null;
  onRetry: () => void;
}) {
  return (
    <SurfaceCard padding="md" className="space-y-3">
      <Text weight="semibold">Xuất dữ liệu</Text>
      <Text size="sm" tone="secondary">Tạo tệp CSV gồm toàn bộ giao dịch để lưu hoặc mở bằng bảng tính. Tệp chứa số liệu thật của bạn; hãy chỉ chia sẻ cho nơi tin cậy.</Text>
      <div>
        <BaseButton aria-label="Tạo tệp CSV toàn bộ giao dịch" loading={exporting} loadingLabel="Đang xuất dữ liệu…" onClick={onExport}>Tạo tệp CSV</BaseButton>
      </div>
      {exporting ? null : result?.kind === "success" ? (
        <StatusMessage aria-label={`Đã tạo ${result.rowCount} dòng`}>{SETTINGS_EXPORT_SUCCESS_PREFIX} {result.rowCount} {SETTINGS_EXPORT_SUCCESS_SUFFIX}</StatusMessage>
      ) : result?.kind === "empty" ? (
        <StatusMessage variant="plain">{SETTINGS_EXPORT_EMPTY}</StatusMessage>
      ) : result?.kind === "error" ? (
        <div className="space-y-3">
          <StatusMessage tone="danger">{SETTINGS_EXPORT_ERROR}</StatusMessage>
          <BaseButton variant="ghost" onClick={onRetry}>Thử lại</BaseButton>
        </div>
      ) : null}
    </SurfaceCard>
  );
}

export function SettingsPanel({ ownerID, refreshKey = 0 }: { ownerID: string; refreshKey?: number }) {
  const timezone = useAccountTimezone();
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);

  // Generation + owner guards: any owner change invalidates an in-flight export,
  // and its aborted response can neither paint nor download.
  const generationRef = useRef(0);
  const ownerRef = useRef(ownerID);
  const exportControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const ownerChanged = ownerRef.current !== ownerID;
    ownerRef.current = ownerID;
    if (ownerChanged) {
      // Account switch/logout: abort the stale request, drop its result and
      // reset every transient status. The previous owner's CSV never lands.
      generationRef.current += 1;
      exportControllerRef.current?.abort();
      exportControllerRef.current = null;
      setExporting(false);
      setResult(null);
    } else if (generationRef.current !== 0) {
      // A same-owner refresh (manual or auth-driven) must not leave an old
      // "Đã tạo N dòng." confirmation on screen.
      setResult(null);
    }
    return () => {
      // Unmount/navigation aborts too; the service discards aborted responses.
      exportControllerRef.current?.abort();
      exportControllerRef.current = null;
    };
  }, [ownerID, refreshKey]);

  const startExport = useCallback(async () => {
    if (exporting) return;
    const generation = ++generationRef.current;
    const controller = new AbortController();
    exportControllerRef.current = controller;
    setExporting(true);
    setResult(null);
    try {
      const outcome = await exportOwnerTransactionsCSV({ timezone, signal: controller.signal });
      if (generationRef.current !== generation || ownerRef.current !== ownerID) return;
      if (outcome.status === "exported") setResult({ kind: "success", rowCount: outcome.rowCount });
      else setResult({ kind: "empty" });
    } catch {
      if (generationRef.current !== generation || ownerRef.current !== ownerID) return;
      const aborted = exportControllerRef.current !== controller;
      if (aborted) return;
      setResult({ kind: "error" });
    } finally {
      if (exportControllerRef.current === controller) exportControllerRef.current = null;
      if (generationRef.current === generation && ownerRef.current === ownerID) setExporting(false);
    }
  }, [exporting, ownerID, timezone]);

  return (
    <section className="space-y-3" aria-label="Cài đặt">
      <ScreenHeader title="Cài đặt" />
      <SettingsDailyReminderCard ownerID={ownerID} refreshKey={refreshKey} />
      <SettingsExportCard
        onExport={() => void startExport()}
        exporting={exporting}
        result={result}
        onRetry={() => void startExport()}
      />
    </section>
  );
}
