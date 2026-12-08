import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BaseButton } from "../atoms/BaseButton";
import { BaseSelect, BaseTextInput, FormField } from "../atoms/FormField";
import { BaseBottomSheet } from "../molecules/BaseBottomSheet";
import { AmountField } from "../molecules/AmountField";
import { StatusMessage } from "../atoms/StatusMessage";
import { StatusBadge } from "../atoms/StatusBadge";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { Divider } from "../atoms/Divider";
import { fetchWallets, type Wallet } from "../../services/wallets";
import { fetchCategories, type Category } from "../../services/categories";
import { createRecurring, deleteRecurring, fetchRecurring, runDueRecurring, updateRecurring, type RecurringFrequency, type RecurringInput, type RecurringSchedule } from "../../services/recurring";
import { instantFromLocalDateTime, localDateTimeAt } from "../../services/accountTime";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { formatVND } from "../utils/format";
import { categoryAppliesToTransaction } from "../../services/transactionLogic";

type Draft = { name: string; walletID: string; categoryID: string; type: "income" | "expense"; amount: string; note: string; frequency: RecurringFrequency; interval: string; nextRunAt: string; endsAt: string; active: boolean };
const frequencies: Array<{ value: RecurringFrequency; label: string }> = [{ value: "daily", label: "Hàng ngày" }, { value: "weekly", label: "Hàng tuần" }, { value: "monthly", label: "Hàng tháng" }, { value: "yearly", label: "Hàng năm" }];
const intervalErrorText = "Khoảng lặp phải là số nguyên dương (chỉ chữ số 0-9, cho phép khoảng trắng hai đầu).";

// Mirrors native MPFormat.parsePositiveInteger: trim surrounding whitespace,
// accept ASCII digits only (leading zeros included), then require a positive
// safe integer. Never sanitize; return null so the caller keeps the user's
// exact draft text and shows a validation error.
function strictPositiveInteger(value: string): number | null {
  const trimmed = value.trim();
  if (!/^[0-9]+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function draftFromSchedule(schedule: RecurringSchedule, timezone: string): Draft {
  return { name: schedule.name, walletID: schedule.wallet_id, categoryID: schedule.category_id ?? "", type: schedule.type, amount: String(schedule.amount), note: schedule.note ?? "", frequency: schedule.frequency, interval: String(schedule.interval), nextRunAt: localDateTimeAt(new Date(schedule.next_run_at), timezone), endsAt: schedule.ends_at ? localDateTimeAt(new Date(schedule.ends_at), timezone) : "", active: schedule.active };
}

export function RecurringPanel({ ownerID, refreshKey = 0, onChanged }: { ownerID: string; refreshKey?: number; onChanged: () => void }) {
  const timezone = useAccountTimezone();
  const [rows, setRows] = useState<RecurringSchedule[]>([]);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [editor, setEditor] = useState<RecurringSchedule | "new" | null>(null);
  // In-memory draft per existing schedule id. Hủy keeps it for the mounted
  // panel, a different row opens its own entry, a successful save deletes it,
  // and route leave (unmount) or owner switch drops the whole map.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [runMessage, setRunMessage] = useState("");
  const [running, setRunning] = useState(false);

  // Generation guard: responses from an abandoned load (owner switch, refresh,
  // logout) never paint, mirroring the native loadGeneration contract.
  const generationRef = useRef(0);
  const ownerEpochRef = useRef(0);
  const ownerRef = useRef(ownerID);

  useEffect(() => () => { ++ownerEpochRef.current; }, [ownerID]);

  const load = useCallback(async () => {
    const generation = ++generationRef.current;
    setLoading(true);
    try {
      const [nextRows, nextWallets, nextCategories] = await Promise.all([fetchRecurring(), fetchWallets(), fetchCategories()]);
      if (generationRef.current !== generation) return;
      setRows(nextRows);
      setWallets(nextWallets.filter(wallet => wallet.type !== "credit"));
      setCategories(nextCategories);
      setError("");
    } catch {
      if (generationRef.current !== generation) return;
      setError("Không thể tải lịch định kỳ.");
    } finally {
      if (generationRef.current === generation) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const ownerChanged = ownerRef.current !== ownerID;
    ownerRef.current = ownerID;
    if (ownerChanged) {
      // Reset every view, draft and dialog so no previous-owner row can repaint.
      setRows([]);
      setWallets([]);
      setCategories([]);
      setEditor(null);
      setDrafts({});
      setError("");
      setRunMessage("");
      setRunning(false);
    }
    void load();
    return () => { ++generationRef.current; };
  }, [ownerID, refreshKey, load]);
  const walletNames = useMemo(() => new Map(wallets.map(wallet => [wallet.id, wallet.name])), [wallets]);
  const persistDraft = useCallback((key: string, nextDraft: Draft) => {
    setDrafts(current => (current[key] === nextDraft ? current : { ...current, [key]: nextDraft }));
  }, []);
  const openEditor = (target: RecurringSchedule | "new") => {
    if (target !== "new") {
      setDrafts(current => (current[target.id] ? current : { ...current, [target.id]: draftFromSchedule(target, timezone) }));
    }
    setEditor(target);
  };
  const runDue = async () => {
    if (running) return;
    const ownerEpoch = ownerEpochRef.current;
    try {
      setRunning(true);
      const result = await runDueRecurring();
      if (ownerEpochRef.current !== ownerEpoch) return;
      setRunMessage(`Đã tạo ${result.created} giao dịch đến hạn.`);
      void load();
      onChanged();
    } catch {
      if (ownerEpochRef.current !== ownerEpoch) return;
      setRunMessage("Không thể chạy lịch đến hạn.");
    } finally {
      if (ownerEpochRef.current === ownerEpoch) setRunning(false);
    }
  };

  const renderedOwnerEpoch = ownerEpochRef.current;
  if (loading) return <StatusMessage>Đang tải lịch định kỳ...</StatusMessage>;
  return <>
    <SurfaceCard padding="md"><div className="flex items-center justify-between gap-3"><div><Text size="xl" weight="bold">Giao dịch định kỳ</Text><Text size="sm" tone="secondary" className="mt-1">Lịch bật sẽ sinh giao dịch thường, mỗi kỳ chỉ một lần.</Text></div><BaseButton size="sm" onClick={() => openEditor("new")}>Thêm</BaseButton></div><div className="mt-3 flex gap-2"><BaseButton variant="chip" size="sm" loading={running} onClick={() => void runDue()}>Chạy đến hạn</BaseButton>{runMessage ? <Text size="xs" tone="secondary" className="self-center">{runMessage}</Text> : null}</div></SurfaceCard>
    {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
    {rows.length === 0 ? <StatusMessage variant="plain">Chưa có lịch định kỳ.</StatusMessage> : <div className="space-y-2">{rows.map(row => <SurfaceCard key={row.id} padding="md"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><Text weight="bold" className="truncate">{row.name}</Text><Text size="xs" tone="secondary">{row.type === "expense" ? "Khoản chi" : "Khoản thu"} · {frequencyLabel(row.frequency, row.interval)} · {walletNames.get(row.wallet_id) ?? "Ví đã xóa"}</Text><Text size="sm" numeric className="mt-2">{formatVND(row.amount)} · lần tới {new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(row.next_run_at))}</Text></div><StatusBadge label={row.active ? "Đang bật" : "Tạm dừng"} tone={row.active ? "success" : "muted"} /></div><div className="mt-3 flex gap-2"><BaseButton variant="chip" size="sm" onClick={() => openEditor(row)}>Sửa</BaseButton><BaseButton variant="ghost" size="sm" onClick={() => void remove(row)}>Xóa</BaseButton></div></SurfaceCard>)}</div>}
    {editor ? <RecurringSheet key={editor === "new" ? "new" : editor.id} schedule={editor === "new" ? undefined : editor} initialDraft={editor === "new" ? undefined : drafts[editor.id]} onDraftChange={persistDraft} wallets={wallets} categories={categories} timezone={timezone} onClose={() => setEditor(null)} onSaved={() => { if (ownerEpochRef.current !== renderedOwnerEpoch) return; if (editor !== "new") { const savedID = editor.id; setDrafts(current => { if (!(savedID in current)) return current; const next = { ...current }; delete next[savedID]; return next; }); } setEditor(null); void load(); onChanged(); }} /> : null}
  </>;
  async function remove(row: RecurringSchedule) { if (!window.confirm(`Xóa lịch “${row.name}”? Các giao dịch đã tạo vẫn giữ nguyên.`)) return; const ownerEpoch = ownerEpochRef.current; try { await deleteRecurring(row.id); if (ownerEpochRef.current !== ownerEpoch) return; void load(); onChanged(); } catch { if (ownerEpochRef.current !== ownerEpoch) return; setError("Không thể xóa lịch định kỳ."); } }
}

function RecurringSheet({ schedule, initialDraft, onDraftChange, wallets, categories, timezone, onClose, onSaved }: { schedule?: RecurringSchedule; initialDraft?: Draft; onDraftChange: (key: string, draft: Draft) => void; wallets: Wallet[]; categories: Category[]; timezone: string; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => initialDraft ?? (schedule ? draftFromSchedule(schedule, timezone) : { name: "", walletID: wallets[0]?.id ?? "", categoryID: "", type: "expense", amount: "", note: "", frequency: "monthly", interval: "1", nextRunAt: localDateTimeAt(new Date(), timezone), endsAt: "", active: true }));
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState("");
  const draftKey = schedule?.id;
  const intervalInvalid = strictPositiveInteger(draft.interval) === null;
  const wallet = wallets.find(item => item.id === draft.walletID);
  const visibleCategories = categories.filter(category => categoryAppliesToTransaction(category, draft.type, draft.walletID, wallet?.type));
  const retainedArchivedCategory = schedule?.category_id === draft.categoryID ? categories.find(category => category.id === draft.categoryID && category.is_active === false) : undefined;
  // Report every draft change upward so Hủy/reopen in the mounted panel can
  // resume the same item's values. The parent ignores this for "new".
  useEffect(() => {
    if (draftKey) onDraftChange(draftKey, draft);
  }, [draft, draftKey, onDraftChange]);
  useEffect(() => {
    if (!visibleCategories.some(category => category.id === draft.categoryID) && !retainedArchivedCategory) setDraft(current => ({ ...current, categoryID: visibleCategories[0]?.id ?? "" }));
  }, [draft.categoryID, visibleCategories, retainedArchivedCategory]);
  const save = async () => {
    if (savingRef.current) return;
    const amount = Number(draft.amount);
    const interval = strictPositiveInteger(draft.interval);
    if (interval === null) { setError(intervalErrorText); return; }
    if (!draft.name.trim() || !draft.walletID || !draft.categoryID || (!visibleCategories.some(category => category.id === draft.categoryID) && !retainedArchivedCategory) || !Number.isSafeInteger(amount) || amount <= 0) { setError("Nhập tên, ví, nhóm và số tiền hợp lệ."); return; }
    try {
      const nextRunAt = instantFromLocalDateTime(draft.nextRunAt, timezone);
      const endsAt = draft.endsAt ? instantFromLocalDateTime(draft.endsAt, timezone) : null;
      if (endsAt && endsAt < nextRunAt) { setError("Ngày kết thúc phải sau lần chạy kế tiếp."); return; }
      const input: RecurringInput = { name: draft.name.trim(), wallet_id: draft.walletID, category_id: draft.categoryID || null, type: draft.type, amount, note: draft.note.trim() || null, frequency: draft.frequency, interval, next_run_at: nextRunAt, ends_at: endsAt, active: draft.active };
      savingRef.current = true;
      setSaving(true); setError(""); if (schedule) await updateRecurring(schedule.id, input); else await createRecurring(input); onSaved();
    } catch { setError("Không thể lưu lịch định kỳ."); } finally { savingRef.current = false; setSaving(false); }
  };
  return <BaseBottomSheet presentation="form" title={schedule ? "Sửa lịch định kỳ" : "Thêm lịch định kỳ"} closeLabel="Hủy" closingDisabled={saving} onClose={onClose} footer={<BaseButton className="w-full" size="lg" loading={saving} disabled={!draft.categoryID} onClick={() => void save()}>Lưu lịch</BaseButton>}><div className="space-y-3"><StatusMessage variant="plain">Lịch chạy theo múi giờ {timezone}. Lần chạy tạo giao dịch độc lập để bạn sửa/xóa sau.</StatusMessage>{retainedArchivedCategory ? <StatusMessage>Nhóm đã lưu trữ; lịch hiện tại vẫn giữ nhóm này. Chọn nhóm đang hoạt động để thay đổi.</StatusMessage> : null}{error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}<SurfaceCard tone="form" padding="md"><FormField label="Tên lịch"><BaseTextInput aria-label="Tên lịch" value={draft.name} disabled={saving} onChange={event => setDraft(current => ({ ...current, name: event.target.value }))} /></FormField><Divider /><FormField label="Loại"><BaseSelect value={draft.type} disabled={saving} onChange={event => setDraft(current => ({ ...current, type: event.target.value as Draft["type"], categoryID: "" }))}><option value="expense">Khoản chi</option><option value="income">Khoản thu</option></BaseSelect></FormField><Divider /><FormField label="Ví"><BaseSelect value={draft.walletID} disabled={saving} onChange={event => setDraft(current => ({ ...current, walletID: event.target.value }))}>{wallets.map(wallet => <option key={wallet.id} value={wallet.id}>{wallet.name}</option>)}</BaseSelect></FormField><Divider /><AmountField value={draft.amount} disabled={saving} onChange={value => setDraft(current => ({ ...current, amount: value }))} /><Divider /><FormField label="Nhóm"><BaseSelect required value={draft.categoryID} disabled={saving} onChange={event => setDraft(current => ({ ...current, categoryID: event.target.value }))}>{retainedArchivedCategory ? <option value={retainedArchivedCategory.id}>{retainedArchivedCategory.name} (đã lưu trữ)</option> : null}{visibleCategories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</BaseSelect></FormField><Divider /><FormField label="Tần suất"><BaseSelect value={draft.frequency} disabled={saving} onChange={event => setDraft(current => ({ ...current, frequency: event.target.value as RecurringFrequency }))}>{frequencies.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</BaseSelect></FormField><div className="grid grid-cols-2 gap-3"><div><FormField label="Mỗi"><BaseTextInput aria-label="Khoảng lặp" aria-invalid={intervalInvalid || undefined} type="text" inputMode="numeric" autoComplete="off" value={draft.interval} disabled={saving} onChange={event => setDraft(current => ({ ...current, interval: event.target.value }))} /></FormField>{intervalInvalid ? <StatusMessage variant="plain" tone="danger">{intervalErrorText}</StatusMessage> : null}</div><FormField label="Trạng thái"><BaseSelect value={draft.active ? "active" : "paused"} disabled={saving} onChange={event => setDraft(current => ({ ...current, active: event.target.value === "active" }))}><option value="active">Đang bật</option><option value="paused">Tạm dừng</option></BaseSelect></FormField></div><Divider /><FormField label="Lần chạy kế tiếp"><BaseTextInput type="datetime-local" value={draft.nextRunAt} disabled={saving} onChange={event => setDraft(current => ({ ...current, nextRunAt: event.target.value }))} /></FormField><FormField label="Kết thúc (tùy chọn)"><BaseTextInput type="datetime-local" value={draft.endsAt} disabled={saving} onChange={event => setDraft(current => ({ ...current, endsAt: event.target.value }))} /></FormField><Divider /><FormField label="Ghi chú"><BaseTextInput variant="inline" value={draft.note} disabled={saving} onChange={event => setDraft(current => ({ ...current, note: event.target.value }))} /></FormField></SurfaceCard></div></BaseBottomSheet>;
}

function frequencyLabel(frequency: RecurringFrequency, interval: number): string { const label = frequencies.find(item => item.value === frequency)?.label ?? frequency; return interval === 1 ? label : `Mỗi ${interval} ${label.toLowerCase().replace("hàng ", "")}`; }
