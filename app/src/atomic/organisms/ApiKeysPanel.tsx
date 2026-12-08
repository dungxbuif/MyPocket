import { useCallback, useEffect, useRef, useState } from "react";
import { BaseModal } from "../atoms/BaseModal";
import { BaseButton } from "../atoms/BaseButton";
import { Divider } from "../atoms/Divider";
import { BaseTextInput, FormField } from "../atoms/FormField";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { ScreenHeader } from "../molecules/ScreenHeader";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { formatAccountDateTime } from "../../services/accountTime";
import {
  activeAPIKeys,
  createAPIKey,
  fetchAPIKeys,
  isAmbiguousCreateFailure,
  isAPIKeyExpired,
  parseAPIKeyName,
  revokeAPIKey,
  type APIKey,
} from "../../services/apiKeys";

/**
 * Web port of the native `AccountView` API-key surface. Page contract:
 * docs/design/pages/account-settings/README.md. This organism owns fetching,
 * state and composition; every visual is a shared atomic base.
 *
 * The one-time secret lives only in transient component state: masked by
 * default, explicit reveal/copy, never written to storage or logs, and
 * cleared on owner change, revoke of the created key, unmount/navigation.
 * The backend create is not idempotent, so an ambiguous (no-response) create
 * is never retried and never claims a secret exists.
 */

export const API_KEY_SECRET_MASK = "••••••••••••";

export const AMBIGUOUS_CREATE_NOTICE =
  "Không nhận được phản hồi sau khi tạo API key. Không tự động thử lại vì server không hỗ trợ tạo key idempotent; thử lại có thể tạo thêm key mới. Kiểm tra danh sách bên dưới: nếu key vừa tạo xuất hiện mà bạn không giữ được secret, hãy thu hồi key đó rồi tạo key khác.";

/** Expiry line for key rows; empty when the key has no `expires_at`. */
export function apiKeyExpiryText(apiKey: Pick<APIKey, "expires_at">, timezone: string, now = new Date()): string {
  if (!apiKey.expires_at) return "";
  if (isAPIKeyExpired(apiKey, now)) return "Đã hết hạn";
  return `Hết hạn ${formatAccountDateTime(apiKey.expires_at, timezone)}`;
}

export function ApiKeysFullAccessWarning() {
  return (
    <Text size="sm" tone="secondary">API key có toàn quyền đọc và thay đổi dữ liệu tài khoản của bạn. Chỉ chia sẻ với dịch vụ bạn tin tưởng.</Text>
  );
}

export function ApiKeyRowCard({ apiKey, timezone, onRevoke }: { apiKey: APIKey; timezone: string; onRevoke: (apiKey: APIKey) => void }) {
  const expiry = apiKeyExpiryText(apiKey, timezone);
  return (
    <div className="flex items-start justify-between gap-3 p-4">
      <div className="min-w-0">
        <Text weight="semibold" className="truncate">{apiKey.name}</Text>
        <Text size="xs" tone="secondary">Toàn quyền tài khoản</Text>
        {expiry ? <Text size="xs" tone="secondary">{expiry}</Text> : null}
      </div>
      <BaseButton variant="danger" size="sm" aria-label={`Thu hồi API key ${apiKey.name}`} onClick={() => onRevoke(apiKey)}>Thu hồi</BaseButton>
    </div>
  );
}

/**
 * One-time secret block. While masked, the secret string is absent from the
 * DOM and the accessibility tree; the revealed value disables ordinary text
 * selection so the bounded copy action stays the supported transfer path.
 */
export function ApiKeysSecretBlock({
  secret,
  revealed,
  copyMessage,
  copyError,
  onToggleReveal,
  onCopy,
}: {
  secret: string;
  revealed: boolean;
  copyMessage: string;
  copyError: string;
  onToggleReveal: () => void;
  onCopy: () => void;
}) {
  return (
    <div className="space-y-2" aria-live="polite">
      <Text weight="semibold">Secret chỉ hiển thị một lần</Text>
      {revealed ? (
        <Text numeric className="select-none break-all">{secret}</Text>
      ) : (
        <Text numeric className="select-none" aria-label="API key đã ẩn">{API_KEY_SECRET_MASK}</Text>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <BaseButton variant="secondary" size="sm" aria-pressed={revealed} onClick={onToggleReveal}>{revealed ? "Ẩn API key" : "Hiện API key"}</BaseButton>
        <BaseButton variant="secondary" size="sm" onClick={onCopy}>Sao chép API key</BaseButton>
      </div>
      {copyMessage ? <StatusMessage variant="plain">{copyMessage}</StatusMessage> : null}
      {copyError ? <StatusMessage tone="danger" variant="plain">{copyError}</StatusMessage> : null}
    </div>
  );
}

export function ApiKeysCreateEditor({
  name,
  busy = false,
  error = "",
  onNameChange,
  onCancel,
  onSubmit,
}: {
  name: string;
  busy?: boolean;
  error?: string;
  onNameChange: (name: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <div className="space-y-2">
      <FormField label="Tên key">
        <BaseTextInput aria-label="Tên API key" value={name} disabled={busy} placeholder="Tích hợp báo cáo" onChange={event => onNameChange(event.target.value)} />
      </FormField>
      {error ? <StatusMessage tone="danger" variant="plain">{error}</StatusMessage> : null}
      <div className="flex items-center justify-end gap-2">
        <BaseButton variant="ghost" disabled={busy} onClick={onCancel}>Hủy</BaseButton>
        <BaseButton aria-label="Tạo API key" loading={busy} disabled={busy} onClick={onSubmit}>Tạo</BaseButton>
      </div>
    </div>
  );
}

export function RevokeApiKeyConfirmModal({ apiKey, busy = false, onCancel, onConfirm }: { apiKey: APIKey; busy?: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <BaseModal label="Thu hồi API key?" onClose={busy ? () => {} : onCancel}>
      <div className="space-y-3">
        <Text weight="semibold">Thu hồi API key?</Text>
        <Text size="sm" tone="secondary">Ứng dụng đang dùng key này (ví dụ MCP) sẽ mất quyền truy cập ngay và không khôi phục được.</Text>
        <div className="flex items-center justify-end gap-2">
          <BaseButton variant="ghost" disabled={busy} onClick={onCancel}>Hủy</BaseButton>
          <BaseButton variant="danger" loading={busy} disabled={busy} onClick={onConfirm}>Thu hồi</BaseButton>
        </div>
      </div>
    </BaseModal>
  );
}

type CreatedSecretState = { id: string; name: string; secret: string };

export function ApiKeysPanel({ ownerID, refreshKey = 0, onChanged }: { ownerID: string; refreshKey?: number; onChanged?: () => void }) {
  const timezone = useAccountTimezone();
  const [keys, setKeys] = useState<APIKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showEditor, setShowEditor] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [ambiguousNotice, setAmbiguousNotice] = useState("");
  const [created, setCreated] = useState<CreatedSecretState | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [copyMessage, setCopyMessage] = useState("");
  const [copyError, setCopyError] = useState("");
  const [revokeTarget, setRevokeTarget] = useState<APIKey | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState("");

  // Generation guard: responses from an abandoned load (owner switch, refresh,
  // logout) never paint, mirroring the native loadGeneration contract. A stale
  // create response can never paint another owner's rows or one-time secret.
  const generationRef = useRef(0);
  const ownerRef = useRef(ownerID);

  const clearTransientSecret = useCallback(() => {
    // Memory-only: state holders are dropped, never written to storage/logs.
    setCreated(null);
    setRevealed(false);
    setCopyMessage("");
    setCopyError("");
  }, []);

  const load = useCallback(async () => {
    const generation = ++generationRef.current;
    setLoading(true);
    try {
      const loaded = await fetchAPIKeys();
      if (generationRef.current !== generation) return;
      setKeys(activeAPIKeys(loaded));
      setError("");
    } catch {
      if (generationRef.current !== generation) return;
      // A failed reload keeps previously loaded rows visible with the error.
      setError("Không tải được danh sách API key.");
    } finally {
      if (generationRef.current === generation) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const ownerChanged = ownerRef.current !== ownerID;
    ownerRef.current = ownerID;
    if (ownerChanged) {
      // Reset every row, draft, dialog and the one-time secret so nothing from
      // the previous owner can repaint after an account switch or logout.
      setKeys([]);
      setError("");
      setShowEditor(false);
      setKeyName("");
      setCreateError("");
      setAmbiguousNotice("");
      setRevokeTarget(null);
      setRevokeError("");
      clearTransientSecret();
    }
    void load();
  }, [ownerID, refreshKey, load, clearTransientSecret]);

  // Unmount/navigation only: the transient secret never outlives this panel.
  useEffect(() => {
    return () => {
      clearTransientSecret();
    };
  }, [clearTransientSecret]);

  // Leaving the tab/app re-masks the secret while keeping it in memory, like
  // the native scenePhase behavior.
  useEffect(() => {
    const handler = () => {
      if (document.hidden) setRevealed(false);
    };
    document.addEventListener("visibilitychange", handler);
    return () => document.removeEventListener("visibilitychange", handler);
  }, []);

  const submitCreate = async () => {
    if (creating) return;
    const name = parseAPIKeyName(keyName);
    if (!name) {
      setCreateError("Nhập tên API key.");
      return;
    }
    setCreating(true);
    setCreateError("");
    setAmbiguousNotice("");
    const generation = generationRef.current;
    try {
      const createdKey = await createAPIKey(name);
      if (generationRef.current !== generation || ownerRef.current !== ownerID) return;
      setCreated({ id: createdKey.id, name: createdKey.name, secret: createdKey.secret });
      setRevealed(false);
      setCopyMessage("");
      setCopyError("");
      setKeyName("");
      setShowEditor(false);
      await load();
      onChanged?.();
    } catch (nextError) {
      if (generationRef.current !== generation || ownerRef.current !== ownerID) return;
      if (isAmbiguousCreateFailure(nextError)) {
        // Ambiguous outcome: no retry (create is not idempotent) and no secret
        // claim. Reload so an unexpected key is visible and revocable.
        setAmbiguousNotice(AMBIGUOUS_CREATE_NOTICE);
        await load();
        onChanged?.();
      } else {
        setCreateError(nextError instanceof Error && nextError.message ? nextError.message : "Không tạo được API key.");
      }
    } finally {
      setCreating(false);
    }
  };

  const copySecret = async () => {
    if (!created?.secret) return;
    setCopyMessage("");
    setCopyError("");
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(created.secret);
      setCopyMessage("Đã sao chép API key.");
    } catch {
      setCopyError("Không sao chép được API key.");
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget || revoking) return;
    const target = revokeTarget;
    setRevoking(true);
    try {
      await revokeAPIKey(target.id);
      setRevokeTarget(null);
      setRevokeError("");
      if (created?.id === target.id) clearTransientSecret();
      setKeys(current => current.filter(item => item.id !== target.id));
      onChanged?.();
    } catch {
      setRevokeTarget(null);
      setRevokeError("Không thể thu hồi API key.");
    } finally {
      setRevoking(false);
    }
  };

  return (
    <section className="space-y-3" aria-label="API keys">
      <ScreenHeader
        title="API keys"
        action={
          <div className="flex items-center gap-2">
            <BaseButton variant="chip" size="sm" onClick={() => void load()}>Làm mới</BaseButton>
            <BaseButton variant="chip" size="sm" onClick={() => { setShowEditor(value => !value); setCreateError(""); }}>Tạo API key</BaseButton>
          </div>
        }
      />
      <SurfaceCard padding="md" className="space-y-3">
        <ApiKeysFullAccessWarning />
        {created ? (
          <>
            <Divider />
            <ApiKeysSecretBlock
              secret={created.secret}
              revealed={revealed}
              copyMessage={copyMessage}
              copyError={copyError}
              onToggleReveal={() => setRevealed(value => !value)}
              onCopy={() => void copySecret()}
            />
          </>
        ) : null}
        {ambiguousNotice ? <StatusMessage tone="danger">{ambiguousNotice}</StatusMessage> : null}
        {revokeError ? <StatusMessage tone="danger">{revokeError}</StatusMessage> : null}
        {loading && keys.length === 0 ? (
          <StatusMessage variant="plain">Đang tải API key…</StatusMessage>
        ) : !loading && error && keys.length === 0 ? (
          <div className="space-y-3">
            <StatusMessage tone="danger">{error}</StatusMessage>
            <BaseButton variant="ghost" onClick={() => void load()}>Thử lại</BaseButton>
          </div>
        ) : !loading && keys.length === 0 ? (
          <StatusMessage variant="plain">Chưa có API key.</StatusMessage>
        ) : (
          <div>
            {keys.map((apiKey, index) => (
              <div key={apiKey.id}>
                {index > 0 ? <Divider /> : null}
                <ApiKeyRowCard apiKey={apiKey} timezone={timezone} onRevoke={setRevokeTarget} />
              </div>
            ))}
          </div>
        )}
        {showEditor ? (
          <>
            <Divider />
            <ApiKeysCreateEditor
              name={keyName}
              busy={creating}
              error={createError}
              onNameChange={value => { setKeyName(value); setCreateError(""); }}
              onCancel={() => { if (!creating) { setShowEditor(false); setCreateError(""); } }}
              onSubmit={() => void submitCreate()}
            />
          </>
        ) : null}
      </SurfaceCard>
      {revokeTarget ? (
        <RevokeApiKeyConfirmModal apiKey={revokeTarget} busy={revoking} onCancel={() => setRevokeTarget(null)} onConfirm={() => void confirmRevoke()} />
      ) : null}
    </section>
  );
}
