import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";

import { BaseButton } from "../atoms/BaseButton";
import { BaseSelect, BaseTextArea, FormField } from "../atoms/FormField";
import { Heading } from "../atoms/Heading";
import { Progress } from "../atoms/Progress";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { PageBackHeader } from "../molecules/PageBackHeader";
import { deleteMonthNote, fetchMonthSummary, saveMonthNote, type MonthSummary } from "../../services/months";
import { isMonthKey, jarUsagePercent, monthLabel, monthOptions } from "../../services/monthJarLogic";
import { readSession } from "../../services/auth";
import { formatVND } from "../utils/format";

export function MonthDetailPanel({ ownerID, month: routeMonth, masked, refreshKey = 0 }: { ownerID: string; month: string; masked: boolean; refreshKey?: number }) {
  const navigate = useNavigate();
  const month = isMonthKey(routeMonth) ? routeMonth : undefined;
  const [summary, setSummary] = useState<MonthSummary | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [noteError, setNoteError] = useState("");
  const [saving, setSaving] = useState(false);
  // The scope that `summary`, `draft`, `loading`, `error`, `noteError` and
  // `saving` actually describe. It only advances together with the data it
  // describes (and never during render), so the first render after a prop-only
  // owner/month change — which paints before the clearing effect runs — gates
  // every stale field instead of showing the previous scope's summary, note,
  // error or actions under the new owner/month.
  const [stateScope, setStateScope] = useState<{ ownerID: string; month: string | undefined }>({ ownerID, month });
  const scopeIsRendered = stateScope.ownerID === ownerID && stateScope.month === month;
  const visibleSummary = scopeIsRendered ? summary : null;
  const visibleDraft = scopeIsRendered ? draft : "";
  const visibleNoteError = scopeIsRendered ? noteError : "";
  const visibleSaving = scopeIsRendered && saving;
  const showLoading = !scopeIsRendered || loading;
  const showError = scopeIsRendered ? error : "";
  // A stale draft must never enable the save/reset buttons or raise the
  // "unsaved note" confirmation during the transition render.
  const dirty = visibleSummary !== null && visibleDraft !== visibleSummary.note;
  const monthChoices = useMemo(() => month ? monthOptions(month, 24, 1) : [], [month]);

  // The bound owner and month are checked synchronously against every async
  // completion. `scopeRef` updates during render, so a response that lands
  // after a prop-only owner switch can never paint into the new owner even
  // before the clearing effect runs.
  const ownerRef = useRef(ownerID);
  const monthRef = useRef(month);
  const scopeRef = useRef({ ownerID, month });
  scopeRef.current = { ownerID, month };
  const loadGenerationRef = useRef(0);
  const mutationSessionRef = useRef(0);
  const mutationLockRef = useRef(false);

  const storedOwnerIs = (owner: string) => readSession()?.user.id === owner;

  // Unmount/logout invalidates every pending note callback, so a late write
  // completion cannot read the month back or clear a newer owner's lock.
  useEffect(() => () => {
    ++mutationSessionRef.current;
    mutationLockRef.current = false;
  }, []);

  useEffect(() => {
    const ownerChanged = ownerRef.current !== ownerID;
    const monthChanged = monthRef.current !== month;
    ownerRef.current = ownerID;
    monthRef.current = month;
    const generation = ++loadGenerationRef.current;
    if (ownerChanged) {
      // Drop the previous owner's summary, note draft, errors and pending
      // mutation state immediately. Its late callbacks are invalidated by the
      // owner scope and mutation session before they can touch this owner.
      ++mutationSessionRef.current;
      mutationLockRef.current = false;
      setSummary(null);
      setDraft("");
      setError("");
      setNoteError("");
      setSaving(false);
      setLoading(true);
    } else if (monthChanged) {
      // A write started for the previous month must not release this month's
      // submit lock or paint its readback into the selected month.
      ++mutationSessionRef.current;
      mutationLockRef.current = false;
      setNoteError("");
      setSaving(false);
    }
    if (!month) {
      setStateScope({ ownerID, month });
      setError("Tháng không hợp lệ.");
      setLoading(false);
      return;
    }
    const ownerAtLoad = ownerID;
    const monthAtLoad = month;
    const current = () => loadGenerationRef.current === generation && scopeRef.current.ownerID === ownerAtLoad && scopeRef.current.month === monthAtLoad && storedOwnerIs(ownerAtLoad);
    setLoading(true);
    setError("");
    fetchMonthSummary(month).then((value) => {
      if (!current()) return;
      setSummary(value);
      setDraft(value.note);
      setError("");
      setNoteError("");
      setStateScope({ ownerID: ownerAtLoad, month: monthAtLoad });
    }).catch(() => {
      if (!current()) return;
      // Never leave the previous owner's or month's summary painted around an
      // error banner.
      setSummary(null);
      setDraft("");
      setError("Không thể tải tổng kết tháng này.");
      setStateScope({ ownerID: ownerAtLoad, month: monthAtLoad });
    }).finally(() => { if (current()) setLoading(false); });
    return () => { ++loadGenerationRef.current; };
  }, [ownerID, month, refreshKey]);

  const changeMonth = (next: string) => {
    if (!isMonthKey(next) || next === month) return;
    if (dirty && !window.confirm("Ghi chú đang sửa chưa được lưu. Bỏ thay đổi và chuyển tháng?")) return;
    void navigate({ to: "/months/$month", params: { month: next } });
  };

  const saveNote = async () => {
    if (!month || mutationLockRef.current) return;
    // A click from a stale transition frame (or after the stored session moved
    // on, before this render committed) must not write the old owner's scope.
    if (stateScope.ownerID !== ownerID || stateScope.month !== month || !storedOwnerIs(ownerID)) return;
    const ownerAtStart = ownerID;
    const monthAtStart = month;
    const session = mutationSessionRef.current;
    const current = () => mutationSessionRef.current === session && scopeRef.current.ownerID === ownerAtStart && scopeRef.current.month === monthAtStart && storedOwnerIs(ownerAtStart);
    mutationLockRef.current = true;
    setSaving(true);
    setNoteError("");
    try {
      if (visibleDraft.trim()) await saveMonthNote(month, visibleDraft);
      else await deleteMonthNote(month);
      // A write owned by the previous owner or month must never read the new
      // month back with the current owner's token.
      if (!current()) return;
      const updated = await fetchMonthSummary(month);
      if (!current()) return;
      setSummary(updated);
      setDraft(updated.note);
    } catch {
      if (current()) setNoteError("Không lưu được ghi chú. Nội dung đang nhập vẫn được giữ.");
    } finally {
      if (current()) {
        mutationLockRef.current = false;
        setSaving(false);
      }
    }
  };

  const clearNote = async () => {
    if (!month || !visibleSummary?.note || mutationLockRef.current || !window.confirm(dirty ? "Bỏ ghi chú đang sửa và xóa ghi chú đã lưu của tháng này?" : "Xóa ghi chú của tháng này?")) return;
    if (stateScope.ownerID !== ownerID || stateScope.month !== month || !storedOwnerIs(ownerID)) return;
    const ownerAtStart = ownerID;
    const monthAtStart = month;
    const session = mutationSessionRef.current;
    const current = () => mutationSessionRef.current === session && scopeRef.current.ownerID === ownerAtStart && scopeRef.current.month === monthAtStart && storedOwnerIs(ownerAtStart);
    mutationLockRef.current = true;
    setSaving(true);
    setNoteError("");
    try {
      await deleteMonthNote(month);
      if (!current()) return;
      const updated = await fetchMonthSummary(month);
      if (!current()) return;
      setSummary(updated);
      setDraft(updated.note);
    } catch {
      if (current()) setNoteError("Không xóa được ghi chú. Hãy thử lại.");
    } finally {
      if (current()) {
        mutationLockRef.current = false;
        setSaving(false);
      }
    }
  };

  const openJars = () => {
    if (month) void navigate({ to: "/jars", search: { month } });
  };

  return <>
    <PageBackHeader title="Tổng kết tháng" backTo="/" backLabel="Về tổng quan" />
    <div className="space-y-3 pb-4">
      {month ? <FormField label="Tháng"><BaseSelect aria-label="Chọn tháng tổng kết" value={month} onChange={(event) => changeMonth(event.target.value)}>{monthChoices.map((option) => <option key={option} value={option}>{monthLabel(option)}</option>)}</BaseSelect></FormField> : null}
      {showLoading ? <StatusMessage>Đang tải tổng kết...</StatusMessage> : null}
      {showError ? <StatusMessage tone="danger">{showError}</StatusMessage> : null}
      {!showLoading && !showError && visibleSummary ? <>
        <SurfaceCard padding="md">
          <div className="flex items-start justify-between gap-3"><div><Heading as="h2" size="section">{monthLabel(visibleSummary.month)}</Heading><Text size="sm" tone="secondary">{visibleSummary.is_complete ? "Đã hoàn tất" : "Đang diễn ra"}</Text></div><BaseButton variant="ghost" size="sm" onClick={openJars}>Hũ tháng</BaseButton></div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <Metric label="Thu" value={visibleSummary.income} masked={masked} />
            <Metric label="Chi" value={visibleSummary.expense} masked={masked} />
            <Metric label="Chênh lệch" value={visibleSummary.net} masked={masked} />
            <Metric label="Giao dịch" value={visibleSummary.transaction_count} masked={false} />
          </div>
          <Text size="xs" tone="secondary" className="mt-3">Kỳ báo cáo: {formatLocalRange(visibleSummary.start_at, visibleSummary.next_start_at, visibleSummary.timezone)} (theo múi giờ tài khoản; đầu kỳ kế tiếp không tính).</Text>
        </SurfaceCard>

        <SurfaceCard padding="md">
          <Heading as="h2" size="section">Theo nhóm</Heading>
          {visibleSummary.categories.length === 0 ? <StatusMessage variant="plain">Chưa có giao dịch trong tháng.</StatusMessage> : <div className="mt-3 space-y-3">{visibleSummary.categories.map((row) => <div key={`${row.type}:${row.category_id ?? row.name}`} className="flex items-center justify-between gap-3"><div className="min-w-0"><Text>{row.name}</Text><Text size="xs" tone="secondary">{row.type === "income" ? "Thu" : "Chi"} · {row.count} giao dịch</Text></div><Text numeric weight="semibold">{masked ? "••••••" : formatVND(row.amount)}</Text></div>)}</div>}
        </SurfaceCard>

        <SurfaceCard padding="md">
          <div className="flex items-center justify-between gap-3"><Heading as="h2" size="section">Hũ chi tiêu</Heading><BaseButton variant="ghost" size="sm" onClick={openJars}>Quản lý hũ</BaseButton></div>
          {!visibleSummary.jar_summary || visibleSummary.jar_summary.items.length === 0 ? <StatusMessage variant="plain">Tháng này chưa có hũ hoặc khoản chi gắn hũ.</StatusMessage> : <div className="mt-3 space-y-4">{visibleSummary.jar_summary.items.map((item) => {
            const allocation = item.calculated_allocation ?? (item.allocation_mode === "fixed" ? item.allocation_amount : undefined);
            const usage = jarUsagePercent(item.spent, allocation);
            return <div key={item.jar_id}><div className="flex items-center justify-between gap-3"><Text>{item.name}</Text><Text numeric>{masked ? "••••••" : formatVND(item.spent)}</Text></div>{usage !== null ? <div className="mt-2"><Progress value={usage} label={`Mức sử dụng hũ ${item.name}`} danger={usage > 100} /><Text size="xs" tone={usage > 100 ? "danger" : "secondary"}>{Math.round(usage)}% phân bổ</Text></div> : null}</div>;
          })}</div>}
        </SurfaceCard>

        <SurfaceCard padding="md">
          <Heading as="h2" size="section">Ghi chú của tôi</Heading>
          <div className="mt-3"><FormField label="Ghi chú tháng"><BaseTextArea aria-label="Ghi chú tháng" rows={5} maxLength={5000} value={visibleDraft} onChange={(event) => setDraft(event.target.value)} placeholder="Điều bạn muốn ghi nhớ về tháng này" /></FormField><Text size="xs" tone="secondary">{visibleDraft.length}/5000</Text></div>
          {visibleNoteError ? <div className="mt-3"><StatusMessage tone="danger">{visibleNoteError}</StatusMessage></div> : null}
          <div className="mt-3 flex flex-wrap gap-2"><BaseButton loading={visibleSaving} disabled={!dirty} onClick={() => void saveNote()}>Lưu ghi chú</BaseButton><BaseButton variant="outline" disabled={!dirty || visibleSaving} onClick={() => setDraft(visibleSummary.note)}>Bỏ thay đổi</BaseButton>{visibleSummary.note ? <BaseButton variant="ghost" disabled={visibleSaving} onClick={() => void clearNote()}>Xóa ghi chú</BaseButton> : null}</div>
        </SurfaceCard>
      </> : null}
    </div>
  </>;
}

function Metric({ label, value, masked }: { label: string; value: number; masked: boolean }) {
  return <div><Text size="xs" tone="secondary">{label}</Text><Text numeric weight="bold">{masked ? "••••••" : label === "Giao dịch" ? String(value) : formatVND(value)}</Text></div>;
}

function formatLocalDate(value: string | Date, timezone: string): string {
  return new Intl.DateTimeFormat("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: timezone }).format(new Date(value));
}

// The API range is half-open [start_at, next_start_at). Show the inclusive
// account-local calendar dates instead of timestamps or the raw IANA ID.
function formatLocalRange(startAt: string, nextStartAt: string, timezone: string): string {
  const lastInstant = new Date(new Date(nextStartAt).getTime() - 1);
  return `${formatLocalDate(startAt, timezone)} – ${formatLocalDate(lastInstant, timezone)}`;
}
