import { useCallback, useEffect, useRef, useState } from "react";
import { BaseButton } from "../atoms/BaseButton";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { ScreenHeader } from "../molecules/ScreenHeader";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { exportOwnerTransactionsCSV } from "../../services/settingsExport";

/**
 * Web port of the native `SettingsView`
 * (mobile-ios SecondaryFeatureViews.swift): on-demand CSV export of the
 * whole owner ledger plus the platform-limit explanation for the iOS daily
 * reminder. Page contract:
 * docs/design/pages/account-settings/README.md. This organism owns state,
 * export orchestration and composition; every visual is a shared base.
 *
 * The CSV is transient: never cached between clicks, never persisted to any
 * storage, and an owner switch aborts the in-flight fetch and discards the
 * response so a previous owner's file can never download. The reminder card
 * is static text: a dummy toggle that promises a reminder which never fires
 * is forbidden by the design contract until a real browser/server
 * notification contract exists.
 */

export const SETTINGS_EXPORT_ERROR = "Không tạo được tệp CSV. Cần kết nối mạng.";
export const SETTINGS_EXPORT_EMPTY = "Chưa có giao dịch để xuất.";
export const SETTINGS_EXPORT_SUCCESS_PREFIX = "Đã tạo";
export const SETTINGS_EXPORT_SUCCESS_SUFFIX = "dòng.";

type ExportResult =
  | { kind: "success"; rowCount: number }
  | { kind: "empty" }
  | { kind: "error" };

export function SettingsDailyReminderCard() {
  return (
    <SurfaceCard padding="md" className="space-y-2">
      <Text weight="semibold">Nhắc ghi chi tiêu hằng ngày</Text>
      <Text size="sm" tone="secondary">Tính năng này hiện có trên ứng dụng MyPocket cho iPhone và chưa có trên bản web.</Text>
      <Text size="sm" tone="secondary">Thông báo chỉ nhắc, không chứa số liệu.</Text>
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
      <SettingsDailyReminderCard />
      <SettingsExportCard
        onExport={() => void startExport()}
        exporting={exporting}
        result={result}
        onRetry={() => void startExport()}
      />
    </section>
  );
}
