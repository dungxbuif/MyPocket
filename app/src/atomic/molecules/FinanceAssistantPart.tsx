import { BaseButton } from "../atoms/BaseButton";
import { BaseSelect, FormField } from "../atoms/FormField";
import { Heading } from "../atoms/Heading";
import { Progress } from "../atoms/Progress";
import { StatusBadge } from "../atoms/StatusBadge";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { StatusMessage } from "../atoms/StatusMessage";
import { Text } from "../atoms/Text";
import { useEffect, useRef, useState } from "react";
import { confirmAdvisorAction, confirmAdvisorActionObserved, replaceAdvisorAction } from "../../services/aiAdvisor";
import { readSession } from "../../services/auth";
import { fetchJarMonth } from "../../services/jars";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import type { WalletInput } from "../../services/wallets";

type UnknownRecord = Record<string, unknown>;
type JarAssignmentRow = {
  transactionID: string;
  jarID: string;
  jarName: string;
  note: string;
  amount: number | null;
  occurredAt: string;
  categoryName: string;
  reason: string;
  rejected: boolean;
  rejectReason: string;
};
type JarAssignmentResult = { transactionID: string; status: string; detail?: string };
type JarOption = { id: string; label: string };
type SessionIdentity = { ownerID: string; token: string; refreshToken: string };

function record(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Capture the exact session (owner plus access/refresh token lineage) that owns
 *  this card. Comparing the whole lineage stops a same-owner re-login from
 *  finishing an action that started under the previous session. */
function captureSessionIdentity(ownerID: string): SessionIdentity | null {
  const session = readSession();
  if (!session || !ownerID || session.user.id !== ownerID || !session.token) return null;
  return { ownerID: session.user.id, token: session.token, refreshToken: session.refreshToken };
}

function sessionIdentityCurrent(identity: SessionIdentity): boolean {
  const session = readSession();
  return !!session && session.user.id === identity.ownerID && session.token === identity.token && session.refreshToken === identity.refreshToken;
}

function money(value: unknown, masked: boolean): string {
  if (masked) return "••••";
  const amount = numberValue(value);
  return amount === null ? "Chưa có dữ liệu" : `${new Intl.NumberFormat("vi-VN").format(amount)} ₫`;
}

function count(value: unknown, masked: boolean): string {
  if (masked) return "••••";
  const amount = numberValue(value);
  return amount === null ? "Chưa có dữ liệu" : new Intl.NumberFormat("vi-VN").format(amount);
}

function normalizeType(type: string): string {
  const aliases: Record<string, string> = {
    finance_summary: "metric_group",
    spending_comparison: "period_comparison",
    transaction_search: "transaction_list",
    budget_progress: "budget_status",
    wallet_creation_proposal: "wallet_confirmation",
    budget_creation_proposal: "budget_confirmation",
    budget_update_proposal: "budget_confirmation",
    transaction_creation_proposal: "transaction_confirmation",
    transaction_update_proposal: "transaction_confirmation",
    transaction_delete_proposal: "transaction_confirmation",
    transaction_recategorize_proposal: "transaction_confirmation",
    wallet_transfer_proposal: "transfer_confirmation",
    category_creation_proposal: "category_confirmation",
    category_update_proposal: "category_confirmation",
  };
  return aliases[type] ?? type;
}

function sourceLabel(data: UnknownRecord): string {
  const source = record(data.source);
  if (!source) return "Nguồn dữ liệu tài chính";
  const timezone = typeof source.timezone === "string" ? source.timezone : "";
  return timezone ? `Nguồn dữ liệu · ${timezone}` : "Nguồn dữ liệu tài chính";
}

export function FinanceAssistantPart({ type, data, masked = false, ownerID = "", onCreateWallet }: { type: string; data: unknown; masked?: boolean; ownerID?: string; onCreateWallet?: (input: WalletInput) => Promise<void> }) {
  const payload = record(data);
  const view = payload ? record(payload.view) : null;
  if (!payload || !view) return <SurfaceCard tone="danger" padding="sm"><Text tone="danger">Nội dung trợ lý chưa được hỗ trợ.</Text></SurfaceCard>;
  const normalizedType = normalizeType(type);
  if (normalizedType === "metric_group") {
    return <SurfaceCard padding="sm" className="space-y-2"><Heading as="h3" size="field">Tổng quan kỳ chọn</Heading><div className="grid grid-cols-2 gap-2"><Metric label="Thu nhập" value={view.income} masked={masked} /><Metric label="Chi tiêu" value={view.expense} masked={masked} /><Metric label="Thu trừ chi" value={view.net} masked={masked} /><Metric label="Số giao dịch" value={view.count} masked={masked} format="count" /></div><Text size="micro" tone="secondary">{sourceLabel(payload)}</Text></SurfaceCard>;
  }
  if (normalizedType === "period_comparison") {
    return <SurfaceCard padding="sm" className="space-y-2"><Heading as="h3" size="field">So sánh chi tiêu</Heading><div className="grid grid-cols-3 gap-2"><Metric label="Hiện tại" value={view.current_expense} masked={masked} /><Metric label="Kỳ trước" value={view.previous_expense} masked={masked} /><Metric label="Chênh lệch" value={view.delta} masked={masked} /></div><Text size="micro" tone="secondary">Phần trăm thay đổi chỉ hiển thị khi kỳ trước có số liệu.</Text></SurfaceCard>;
  }
  if (normalizedType === "transaction_list") {
    const items = Array.isArray(view.items) ? view.items.slice(0, 5).map(record).filter((item): item is UnknownRecord => !!item) : [];
    return <SurfaceCard padding="sm" className="space-y-2"><div className="flex items-center justify-between gap-2"><Heading as="h3" size="field">Giao dịch</Heading><Text size="micro" tone="secondary">{String(view.total_count ?? items.length)} dòng</Text></div><div className="space-y-1">{items.map(item => <div className="flex items-center justify-between gap-2 border-b border-line py-2 last:border-0" key={String(item.id)}><Text size="xs">{String(item.note || item.type || "Giao dịch")}</Text><Text size="xs" numeric>{money(item.amount, masked)}</Text></div>)}</div><Text size="micro" tone="secondary">{sourceLabel(payload)}</Text></SurfaceCard>;
  }
  if (normalizedType === "transaction_detail") {
    return <SurfaceCard padding="sm" className="space-y-2"><Heading as="h3" size="field">Chi tiết giao dịch</Heading><Text>{String(view.wallet_name || "Ví")}{view.category_name ? ` · ${String(view.category_name)}` : ""}</Text><Text size="xl" weight="bold" numeric>{money(view.amount, masked)}</Text><Text size="micro" tone="secondary">{view.included_in_reports === false ? "Không tính vào báo cáo" : "Tính vào báo cáo"}{view.transfer_id ? " · Chuyển ví" : ""}</Text></SurfaceCard>;
  }
  if (normalizedType === "wallet_balances" || normalizedType === "goal_progress") {
    const items = Array.isArray(view.items) ? view.items.map(record).filter((item): item is UnknownRecord => !!item) : [];
    const isGoal = normalizedType === "goal_progress";
    return <SurfaceCard padding="sm" className="space-y-2"><Heading as="h3" size="field">{isGoal ? "Tiến độ mục tiêu" : "Số dư các ví"}</Heading><div className="space-y-2">{items.slice(0, 8).map(item => <div className="rounded-lg bg-row p-2" key={String(item.id)}><div className="flex items-center justify-between gap-2"><Text weight="semibold">{String(item.name || "Ví")}</Text><Text numeric weight="bold">{money(item.current_balance, masked)}</Text></div>{isGoal && numberValue(item.target_amount) !== null ? <><Progress value={progress(item.current_balance, item.target_amount)} label={`Tiến độ ${String(item.name || "mục tiêu")}`} className="mt-2" /><Text size="micro" tone="secondary">{count(progress(item.current_balance, item.target_amount), false)}% mục tiêu</Text></> : null}</div>)}</div><Text size="micro" tone="secondary">{sourceLabel(payload)}</Text></SurfaceCard>;
  }
  if (normalizedType === "budget_status") {
    const items = Array.isArray(view.items) ? view.items.map(record).filter((item): item is UnknownRecord => !!item) : [];
    return <SurfaceCard padding="sm" className="space-y-2"><Heading as="h3" size="field">Tiến độ ngân sách</Heading><div className="space-y-2">{items.slice(0, 8).map(item => { const spent = numberValue(item.spent) ?? 0; const limit = numberValue(item.limit_amount) ?? 0; const percent = progress(spent, limit); return <div className="rounded-lg bg-row p-2" key={String(item.id)}><div className="flex items-center justify-between gap-2"><Text weight="semibold">{String(item.name || "Ngân sách")}</Text><Text numeric weight="bold" tone={spent > limit ? "danger" : "ink"}>{count(percent, false)}%</Text></div><Text size="xs" numeric tone="secondary">{money(spent, masked)} / {money(limit, masked)}</Text><Progress value={percent} label={String(item.name || "Ngân sách")} danger={spent > limit} className="mt-2" /></div>; })}</div><Text size="micro" tone="secondary">Tổng: {money(view.spent, masked)} / {money(view.limit_amount, masked)}</Text></SurfaceCard>;
  }
  if (normalizedType === "jar_progress") {
    const items = Array.isArray(view.items) ? view.items.map(record).filter((item): item is UnknownRecord => !!item) : [];
    return <SurfaceCard padding="sm" className="space-y-2"><Heading as="h3" size="field">Tiến độ hũ chi tiêu</Heading><div className="space-y-2">{items.slice(0, 8).map(item => { const spent = numberValue(item.spent) ?? 0; const allocation = numberValue(item.allocation_amount); const percent = allocation === null ? null : progress(spent, allocation); return <div className="rounded-lg bg-row p-2" key={String(item.jar_id)}><div className="flex items-center justify-between gap-2"><Text weight="semibold">{String(item.name || "Hũ")}</Text><Text numeric weight="bold">{money(spent, masked)}</Text></div>{allocation !== null && percent !== null ? <><Text size="xs" numeric tone="secondary">/ {money(allocation, masked)}</Text><Progress value={percent} label={String(item.name || "Hũ")} danger={spent > allocation} className="mt-2" /></> : null}</div>; })}</div><Text size="micro" tone="secondary">Kỳ {String(view.month || "đang chọn")}</Text></SurfaceCard>;
  }
  if (normalizedType === "wallet_confirmation") {
    return <WalletCreationConfirmation view={view} onCreateWallet={onCreateWallet} />;
  }
  if (normalizedType === "jar_assignment_confirmation") {
    return <JarAssignmentConfirmation view={view} masked={masked} ownerID={ownerID} />;
  }
  if (normalizedType === "budget_confirmation") {
    return <BudgetConfirmation view={view} masked={masked} ownerID={ownerID} />;
  }
  if (normalizedType === "transaction_confirmation" || normalizedType === "transfer_confirmation" || normalizedType === "category_confirmation") {
    return <GenericActionConfirmation view={view} masked={masked} ownerID={ownerID} />;
  }
  if (normalizedType === "product_help") {
    const sources = Array.isArray(view.sources) ? view.sources.slice(0, 5).map(record).filter((item): item is UnknownRecord => !!item && typeof item.id === "string" && typeof item.title === "string" && typeof item.excerpt === "string") : [];
    const version = typeof view.version === "string" ? view.version.slice(0, 32) : "";
    return <SurfaceCard padding="sm" className="space-y-2"><div className="flex items-center justify-between gap-2"><Heading as="h3" size="field">Hướng dẫn trong ứng dụng</Heading>{version ? <Text size="micro" tone="secondary">v{version}</Text> : null}</div>{sources.length === 0 ? <Text size="xs" tone="secondary">Chưa tìm thấy hướng dẫn phù hợp.</Text> : <div className="space-y-2">{sources.map(item => <div className="rounded-lg bg-row p-2" key={String(item.id)}><Text weight="semibold" size="xs">{String(item.title).slice(0, 160)}</Text><Text size="xs" tone="secondary">{String(item.excerpt).slice(0, 480)}</Text><Text size="micro" tone="secondary">{String(item.id).slice(0, 128)}</Text></div>)}</div>}</SurfaceCard>;
  }
  return <SurfaceCard tone="muted" padding="sm"><Text size="xs">Dữ liệu {type} đã có nhưng giao diện hiện tại chưa hỗ trợ hiển thị.</Text></SurfaceCard>;
}

function WalletCreationConfirmation({ view, onCreateWallet }: { view: UnknownRecord; onCreateWallet?: (input: WalletInput) => Promise<void> }) {
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const name = typeof view.name === "string" ? view.name : "Ví mới";
  const type = view.type === "goal" || view.type === "credit" ? view.type : "basic";
  const openingBalance = numberValue(view.opening_balance) ?? 0;
  const targetAmount = numberValue(view.target_amount);
  const creditLimit = numberValue(view.credit_limit);
  const input: WalletInput = {
    name,
    type,
    opening_balance: openingBalance,
    is_in_total: view.is_in_total !== false,
    ...(typeof view.description === "string" && view.description ? { description: view.description } : {}),
    ...(targetAmount !== null ? { target_amount: targetAmount } : {}),
    ...(typeof view.target_date === "string" && view.target_date ? { target_date: view.target_date } : {}),
    ...(creditLimit !== null ? { credit_limit: creditLimit } : {}),
    ...(numberValue(view.last_statement_balance) !== null ? { last_statement_balance: numberValue(view.last_statement_balance)! } : {}),
    ...(numberValue(view.statement_day) !== null ? { statement_day: numberValue(view.statement_day)! } : {}),
    ...(numberValue(view.payment_due_day) !== null ? { payment_due_day: numberValue(view.payment_due_day)! } : {}),
  };
  const confirm = async () => {
    if (!onCreateWallet || saving || done) return;
    setSaving(true);
    setError("");
    try {
      await onCreateWallet(input);
      setDone(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Không thể tạo ví sau khi xác nhận.");
    } finally {
      setSaving(false);
    }
  };
  return <SurfaceCard padding="sm" className="space-y-2" role="group" aria-label="Đề xuất tạo ví">
    <Heading as="h3" size="field">Đề xuất tạo ví</Heading>
    <Text>{name} · {type === "goal" ? "Tiết kiệm" : type === "credit" ? "Tín dụng" : "Thông thường"}</Text>
    <Text size="xs" numeric tone="secondary">Số dư ban đầu: {money(openingBalance, false)}</Text>
    {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
    {done ? <StatusMessage>Đã tạo ví sau khi bạn xác nhận.</StatusMessage> : <BaseButton variant="secondary" size="sm" loading={saving} disabled={!onCreateWallet} onClick={() => void confirm()}>Xác nhận tạo ví</BaseButton>}
  </SurfaceCard>;
}

function decodeJarRows(view: UnknownRecord): JarAssignmentRow[] | null {
  const items = Array.isArray(view.assignments) ? view.assignments : [];
  if (items.length === 0 || items.length > 50) return null;
  const rows: JarAssignmentRow[] = [];
  for (const item of items) {
    const row = record(item);
    const transactionID = stringValue(row?.transaction_id).trim();
    if (!row || !transactionID) return null;
    rows.push({
      transactionID,
      jarID: stringValue(row.jar_id),
      jarName: stringValue(row.jar_name),
      note: stringValue(row.note),
      amount: numberValue(row.amount),
      occurredAt: stringValue(row.occurred_at),
      categoryName: stringValue(row.category_name),
      reason: stringValue(row.reason),
      rejected: stringValue(row.status) === "rejected",
      rejectReason: stringValue(row.reject_reason),
    });
  }
  return rows;
}

function decodeResultList(value: unknown): JarAssignmentResult[] {
  if (!Array.isArray(value)) return [];
  const results: JarAssignmentResult[] = [];
  for (const item of value) {
    const row = record(item);
    const transactionID = stringValue(row?.transaction_id).trim();
    if (!row || !transactionID) continue;
    const detail = stringValue(row.detail);
    results.push({ transactionID, status: stringValue(row.status), ...(detail ? { detail } : {}) });
  }
  return results;
}

function persistedResults(view: UnknownRecord): JarAssignmentResult[] {
  const direct = decodeResultList(view.assignment_results);
  if (direct.length) return direct;
  const receipt = record(view.receipt);
  return receipt ? decodeResultList(receipt.assignment_results) : [];
}

function confirmResults(value: unknown): { status: string; results: JarAssignmentResult[]; applied: number; total: number } {
  const root = record(value) ?? {};
  const direct = decodeResultList(root.results);
  const receipt = record(root.receipt);
  const stored = receipt ? decodeResultList(receipt.assignment_results) : [];
  const results = direct.length ? direct : stored;
  const total = numberValue(root.total_count) ?? results.length;
  const applied = numberValue(root.applied_count) ?? results.filter(result => result.status === "applied").length;
  return { status: stringValue(root.status).trim().toLowerCase(), results, applied, total };
}

type JarActionState = "pending" | "applying" | "applied" | "unavailable";

function jarActionState(view: UnknownRecord): JarActionState {
  const status = stringValue(view.status).trim().toLowerCase();
  if (status === "" || status === "pending" || status === "proposed") return "pending";
  if (status === "applying") return "applying";
  if (status === "applied" || status === "saved" || status === "completed") return "applied";
  return "unavailable";
}

function jarActionID(view: UnknownRecord): string | null {
  const actionID = stringValue(view.action_id);
  return actionID && actionID.length <= 128 ? actionID : null;
}

function jarActionContext(view: UnknownRecord): { conversationID: string; generation: number } | null {
  const conversationID = stringValue(view.conversation_id);
  const generation = numberValue(view.generation);
  if (!conversationID || conversationID.length > 128 || generation === null || generation <= 0) return null;
  return { conversationID, generation };
}

function replacedActionID(value: unknown): string | null {
  const root = record(value);
  if (!root) return null;
  const direct = stringValue(root.action_id);
  if (direct) return direct;
  const view = record(root.view);
  return view ? stringValue(view.action_id) || null : null;
}

function resultBadge(status: string): { label: string; tone: "success" | "muted" | "danger" } {
  if (status === "applied") return { label: "Đã gán", tone: "success" };
  if (status === "unchanged") return { label: "Không đổi", tone: "muted" };
  if (status === "conflict") return { label: "Xung đột – đã đổi ở nơi khác", tone: "danger" };
  return { label: "Bỏ qua", tone: "muted" };
}

function JarAssignmentConfirmation({ view, masked, ownerID }: { view: UnknownRecord; masked: boolean; ownerID: string }) {
  const rows = decodeJarRows(view);
  if (!rows) return <SurfaceCard tone="danger" padding="sm"><Text tone="danger">Đề xuất gán hũ chưa đủ dữ liệu để xác nhận.</Text></SurfaceCard>;
  return <JarAssignmentCardBody view={view} rows={rows} masked={masked} ownerID={ownerID} />;
}

function JarAssignmentCardBody({ view, rows, masked, ownerID }: { view: UnknownRecord; rows: JarAssignmentRow[]; masked: boolean; ownerID: string }) {
  const timezone = useAccountTimezone();
  const state = jarActionState(view);
  const persisted = persistedResults(view);
  const month = stringValue(view.month);
  const revision = Math.max(1, numberValue(view.revision) ?? 1);
  const [jarChoice, setJarChoice] = useState<Record<string, string>>({});
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const [jars, setJars] = useState<JarOption[]>([]);
  const [results, setResults] = useState<JarAssignmentResult[] | null>(null);
  const [summary, setSummary] = useState("");
  const [saving, setSaving] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [applied, setApplied] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const isApplied = applied || state === "applied";
  const shownResults = results ?? (isApplied ? persisted : []);
  const renderedSummary = summary || (isApplied && shownResults.length ? `Đã gán ${shownResults.filter(result => result.status === "applied").length}/${shownResults.length} khoản` : "");
  const activeRows = rows.filter(row => !row.rejected && !removed.has(row.transactionID));

  useEffect(() => {
    if (!month) return;
    let cancelled = false;
    void fetchJarMonth(month)
      .then(value => {
        if (cancelled) return;
        setJars(value.items.filter(item => item.active).map(item => ({ id: item.jar_id, label: item.name })));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [month]);

  const jarOptions = (row: JarAssignmentRow): JarOption[] => {
    if (row.jarID && !jars.some(option => option.id === row.jarID)) return [...jars, { id: row.jarID, label: row.jarName || "Hũ đề xuất" }];
    return jars;
  };

  const chosenName = (row: JarAssignmentRow): string => {
    const selected = jarChoice[row.transactionID] ?? row.jarID;
    if (!selected) return "Bỏ gán hũ";
    return jars.find(option => option.id === selected)?.label ?? (row.jarName || "Hũ đã chọn");
  };

  const dateText = (iso: string): string => {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("vi-VN", { day: "2-digit", month: "2-digit", timeZone: timezone }).format(date);
  };

  const apply = async (): Promise<void> => {
    if (saving || inFlight.current || isApplied || activeRows.length === 0) return;
    const actionID = jarActionID(view);
    const context = jarActionContext(view);
    if (!actionID || !context) {
      setError("Đề xuất gán hũ chưa đủ dữ liệu để xác nhận.");
      return;
    }
    // Bind the whole apply flow to the session that exists at the first click.
    // Both the request Bearer and the post-await checks use this snapshot, so a
    // cross-owner handoff or a same-owner re-login can never finish the action.
    const identity = captureSessionIdentity(ownerID);
    if (!identity) {
      setError("Phiên đăng nhập đã thay đổi. Vui lòng mở lại cuộc trò chuyện.");
      return;
    }
    const stopIfSessionChanged = (): boolean => {
      if (sessionIdentityCurrent(identity)) return false;
      // A same-owner token rotation keeps this card mounted, so explain why the
      // apply stopped. A cross-owner handoff unmounted it and must paint nothing.
      if (readSession()?.user.id === ownerID) setError("Phiên đăng nhập đã thay đổi. Vui lòng thử lại.");
      return true;
    };
    inFlight.current = true;
    setSaving(true);
    setError("");
    let confirmID = actionID;
    let phase: "replace" | "confirm" = "confirm";
    try {
      const edited = removed.size > 0 || activeRows.some(row => (jarChoice[row.transactionID] ?? row.jarID) !== row.jarID);
      if (edited) {
        phase = "replace";
        if (stopIfSessionChanged()) return;
        const replacement = await replaceAdvisorAction(actionID, {
          conversation_id: context.conversationID,
          generation: context.generation,
          revision,
          patch: {
            assignments: activeRows.map(row => ({ transaction_id: row.transactionID, jar_id: jarChoice[row.transactionID] ?? row.jarID })),
          },
        }, identity.token);
        if (stopIfSessionChanged()) return;
        const nextActionID = replacedActionID(replacement);
        // A malformed replace response is ambiguous: the server may already have
        // superseded the old card, so retrying the same replace is not safe.
        if (!nextActionID) {
          setError("Không thể lưu chỉnh sửa. Hãy tải lại lịch sử trò chuyện để kiểm tra trạng thái mới nhất trước khi thử lại.");
          return;
        }
        confirmID = nextActionID;
        phase = "confirm";
      }
      // Never confirm under a newer session, even if replace just returned.
      if (stopIfSessionChanged()) return;
      const response = await confirmAdvisorAction(confirmID, { conversation_id: context.conversationID, generation: context.generation }, identity.token);
      if (stopIfSessionChanged()) return;
      const confirmed = confirmResults(response);
      // A 200 is not proof of success: the backend returns 200 with
      // `status:"rejected"` for an already-rejected action. Only `applied` may
      // paint the success summary or disable the card.
      if (confirmed.status !== "applied") {
        if (confirmed.status === "rejected") {
          setRejected(true);
        } else {
          setError(`Đề xuất chưa được áp dụng${confirmed.status ? ` (trạng thái: ${confirmed.status})` : ""}. Tải lại lịch sử trò chuyện để xem trạng thái mới nhất.`);
        }
        return;
      }
      setResults(confirmed.results);
      setSummary(`Đã gán ${confirmed.applied}/${confirmed.total} khoản`);
      setApplied(true);
    } catch (caught) {
      if (stopIfSessionChanged()) return;
      const detail = caught instanceof Error ? caught.message : "";
      const guidance = phase === "replace"
        ? "Không thể lưu chỉnh sửa. Hãy tải lại lịch sử trò chuyện để kiểm tra trạng thái mới nhất trước khi thử lại."
        : confirmID !== actionID
          ? "Không thể xác nhận đề xuất đã chỉnh sửa. Thử lại sẽ không tạo giao dịch mới; hãy tải lại lịch sử để kiểm tra kết quả trước khi thử lại."
          : "Không thể xác nhận đề xuất. Thử lại sẽ không tạo giao dịch mới; nếu đề xuất đã áp dụng, tải lại lịch sử để xem kết quả.";
      setError(detail ? `${guidance} Chi tiết: ${detail}` : guidance);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return <SurfaceCard padding="sm" className="space-y-3" role="group" aria-label="Đề xuất gán hũ">
    <div className="flex items-start justify-between gap-2">
      <Heading as="h3" size="field">Đề xuất gán hũ</Heading>
      <Text size="micro" tone="secondary">{rows.length} khoản</Text>
    </div>
    <div className="space-y-3">
      {rows.filter(row => !removed.has(row.transactionID)).map(row => {
        const result = shownResults.find(item => item.transactionID === row.transactionID);
        return <div key={row.transactionID} className="space-y-1 border-b border-line pb-3 last:border-0">
          <div className="flex items-start justify-between gap-2">
            <Text weight="semibold" className="min-w-0">{row.note || "Khoản chi"}</Text>
            <Text numeric weight="semibold">{money(row.amount, masked)}</Text>
          </div>
          <Text size="xs" tone="secondary">{[dateText(row.occurredAt), row.categoryName].filter(Boolean).join(" · ")}</Text>
          {row.rejected ? <>
            <StatusBadge label="Không đề xuất" tone="muted" />
            <Text size="xs" tone="secondary">{row.rejectReason || row.reason}</Text>
          </> : <>
            {row.reason ? <Text size="xs" tone="secondary">{row.reason}</Text> : null}
            {result ? <>
              <Text size="xs" tone="secondary">Hũ: {chosenName(row)}</Text>
              <StatusBadge label={resultBadge(result.status).label} tone={resultBadge(result.status).tone} />
              {result.detail ? <Text size="xs" tone="secondary">{result.detail}</Text> : null}
            </> : !isApplied && !rejected && !dismissed && state !== "unavailable" && state !== "applying" ? <>
              <FormField label="Hũ">
                <BaseSelect aria-label={`Hũ cho ${row.note || "khoản chi"}`} value={jarChoice[row.transactionID] ?? row.jarID} disabled={saving} onChange={event => setJarChoice(current => ({ ...current, [row.transactionID]: event.target.value }))}>
                  <option value="">Bỏ gán hũ</option>
                  {jarOptions(row).map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                </BaseSelect>
              </FormField>
              <BaseButton variant="ghost" size="sm" disabled={saving} aria-label={`Bỏ khoản ${row.note || "này"}`} onClick={() => setRemoved(current => new Set(current).add(row.transactionID))}>Bỏ khoản này</BaseButton>
            </> : <Text size="xs" tone="secondary">Hũ đề xuất: {chosenName(row)}</Text>}
          </>}
        </div>;
      })}
    </div>
    {renderedSummary ? <StatusMessage tone="success">{renderedSummary}</StatusMessage> : null}
    {!renderedSummary && isApplied && shownResults.length === 0 ? <StatusMessage tone="success">Đã áp dụng đề xuất gán hũ.</StatusMessage> : null}
    {rejected ? <StatusMessage tone="danger">Đề xuất đã bị từ chối hoặc không còn hiệu lực. Tải lại lịch sử trò chuyện để xem trạng thái mới nhất.</StatusMessage> : dismissed || state === "unavailable" ? <StatusMessage>{dismissed ? "Đã bỏ qua đề xuất." : "Đề xuất này không còn hiệu lực. Hãy yêu cầu trợ lý tạo đề xuất mới."}</StatusMessage> : null}
    {!renderedSummary && !isApplied && !rejected && !dismissed && state === "applying" ? <StatusMessage>Đề xuất đang được xử lý.</StatusMessage> : null}
    {!renderedSummary && !isApplied && !rejected && !dismissed && state !== "unavailable" && state !== "applying" ? <>
      {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      <div className="flex flex-wrap items-center gap-2">
        <BaseButton size="sm" loading={saving} disabled={saving || activeRows.length === 0} onClick={() => void apply()}>Áp dụng</BaseButton>
        <BaseButton variant="ghost" size="sm" disabled={saving} onClick={() => setDismissed(true)}>Bỏ qua</BaseButton>
      </div>
    </> : null}
  </SurfaceCard>;
}

function progress(value: unknown, target: unknown): number {
  const current = numberValue(value);
  const limit = numberValue(target);
  if (current === null || limit === null || limit <= 0) return 0;
  return Math.round((current / limit) * 100);
}

type BudgetProposal = {
  action: "create_budget" | "update_budget";
  budgetID: string;
  name: string;
  limitAmount: number;
  walletID: string;
  categoryID: string;
  startDate: string;
  endDate: string;
};

/** A real calendar date in `YYYY-MM-DD` form that round-trips through UTC,
 *  mirroring the native `AssistantBudgetProposal` proposal validation. */
function budgetCalendarDate(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

/** Only a well-formed server proposal envelope may render a review card. The
 *  browser never invents or repairs missing name, limit or date fields. */
function decodedBudgetProposal(view: UnknownRecord): BudgetProposal | null {
  const action = stringValue(view.action).trim();
  if (action !== "create_budget" && action !== "update_budget") return null;
  const name = stringValue(view.name).trim();
  const limitAmount = numberValue(view.limit_amount);
  const startDate = budgetCalendarDate(stringValue(view.start_date).trim());
  const endDate = budgetCalendarDate(stringValue(view.end_date).trim());
  if (!name || name.length > 200 || limitAmount === null || limitAmount <= 0 || !startDate || !endDate || endDate < startDate) return null;
  const budgetID = stringValue(view.budget_id).trim();
  if (action === "update_budget" && !budgetID) return null;
  return {
    action,
    budgetID,
    name,
    limitAmount,
    walletID: stringValue(view.wallet_id).trim(),
    categoryID: stringValue(view.category_id).trim(),
    startDate,
    endDate,
  };
}

/** The first confirm dispatch returns the ordinary budget resource; only a
 *  later action replay returns `status:"applied"`. Verify every proposed field
 *  and the captured owner before treating that first resource as success. */
function savedBudgetMatchesProposal(value: UnknownRecord, proposal: BudgetProposal, ownerID: string): boolean {
  const id = stringValue(value.id).trim();
  return !!id && (!proposal.budgetID || id === proposal.budgetID)
    && stringValue(value.owner_id) === ownerID
    && stringValue(value.name) === proposal.name
    && numberValue(value.limit_amount) === proposal.limitAmount
    && stringValue(value.start_date) === proposal.startDate
    && stringValue(value.end_date) === proposal.endDate
    && stringValue(value.wallet_id) === proposal.walletID
    && stringValue(value.category_id) === proposal.categoryID;
}

function BudgetConfirmation({ view, masked, ownerID }: { view: UnknownRecord; masked: boolean; ownerID: string }) {
  const proposal = decodedBudgetProposal(view);
  if (!proposal) return <SurfaceCard tone="danger" padding="sm"><Text tone="danger">Đề xuất ngân sách chưa đủ dữ liệu để xác nhận.</Text></SurfaceCard>;
  return <BudgetConfirmationCard view={view} proposal={proposal} masked={masked} ownerID={ownerID} />;
}

function BudgetConfirmationCard({ view, proposal, masked, ownerID }: { view: UnknownRecord; proposal: BudgetProposal; masked: boolean; ownerID: string }) {
  const state = jarActionState(view);
  const isUpdate = proposal.action === "update_budget";
  const title = isUpdate ? "Đề xuất cập nhật ngân sách" : "Đề xuất tạo ngân sách";
  const [saving, setSaving] = useState(false);
  const [applied, setApplied] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const actionID = jarActionID(view);
  const context = jarActionContext(view);
  const isApplied = applied || state === "applied";
  const readonly = isApplied || rejected || state === "unavailable" || state === "applying";

  const confirm = async (): Promise<void> => {
    if (saving || inFlight.current || readonly) return;
    if (!actionID || !context) {
      setError("Đề xuất ngân sách chưa đủ dữ liệu để xác nhận.");
      return;
    }
    // Bind the whole confirm flow to the session that exists at the first
    // click: the request Bearer and every post-await check use this snapshot,
    // so a cross-owner handoff or a same-owner re-login can never finish the
    // old session's persisted action.
    const identity = captureSessionIdentity(ownerID);
    if (!identity) {
      setError("Phiên đăng nhập đã thay đổi. Vui lòng mở lại cuộc trò chuyện.");
      return;
    }
    const stopIfSessionChanged = (): boolean => {
      if (sessionIdentityCurrent(identity)) return false;
      // A same-owner token rotation keeps this card mounted, so explain why
      // the confirm stopped. A cross-owner handoff unmounted it and must
      // paint nothing.
      if (readSession()?.user.id === ownerID) setError("Phiên đăng nhập đã thay đổi. Vui lòng thử lại.");
      return true;
    };
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const response = await confirmAdvisorAction(actionID, { conversation_id: context.conversationID, generation: context.generation }, identity.token);
      if (stopIfSessionChanged()) return;
      const confirmed = record(response) ?? {};
      const status = stringValue(confirmed.status).trim().toLowerCase();
      // The first dispatch returns a budget resource; a replay returns an
      // action status. A rejected/unknown status is never proof of success.
      if (status !== "applied" && !(status === "" && savedBudgetMatchesProposal(confirmed, proposal, identity.ownerID))) {
        if (status === "rejected") {
          setRejected(true);
        } else {
          setError(`Đề xuất chưa được áp dụng${status ? ` (trạng thái: ${status})` : ""}. Tải lại lịch sử trò chuyện để xem trạng thái mới nhất.`);
        }
        return;
      }
      setApplied(true);
    } catch (caught) {
      if (stopIfSessionChanged()) return;
      const detail = caught instanceof Error ? caught.message : "";
      const guidance = isUpdate
        ? "Không thể xác nhận cập nhật ngân sách. Thử lại sẽ không tạo ngân sách mới; nếu đề xuất đã áp dụng, tải lại lịch sử để xem kết quả."
        : "Không thể xác nhận đề xuất ngân sách. Thử lại sẽ không tạo ngân sách mới; nếu đề xuất đã áp dụng, tải lại lịch sử để xem kết quả.";
      setError(detail ? `${guidance} Chi tiết: ${detail}` : guidance);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return <SurfaceCard padding="sm" className="space-y-2" role="group" aria-label={title}>
    <Heading as="h3" size="field">{title}</Heading>
    <Text size="micro" tone="secondary">{isUpdate ? "Cập nhật ngân sách" : "Ngân sách mới"}</Text>
    <Text weight="semibold">{proposal.name}</Text>
    <div className="rounded-lg bg-row p-2"><Text size="micro" tone="secondary">Giới hạn</Text><Text weight="bold" numeric>{money(proposal.limitAmount, masked)}</Text></div>
    <Text size="xs" tone="secondary">Thời gian: {proposal.startDate} → {proposal.endDate}</Text>
    {proposal.walletID ? <Text size="xs" tone="secondary">Phạm vi ví: Ví đã chọn</Text> : null}
    {proposal.categoryID ? <Text size="xs" tone="secondary">Danh mục: Danh mục đã chọn</Text> : null}
    {isApplied ? <StatusMessage tone="success">{isUpdate ? "Đã cập nhật ngân sách sau khi bạn xác nhận." : "Đã tạo ngân sách sau khi bạn xác nhận."}</StatusMessage> : null}
    {rejected ? <StatusMessage tone="danger">Đề xuất đã bị từ chối hoặc không còn hiệu lực. Tải lại lịch sử trò chuyện để xem trạng thái mới nhất.</StatusMessage> : null}
    {state === "unavailable" && !rejected ? <StatusMessage>Đề xuất này không còn hiệu lực. Hãy yêu cầu trợ lý tạo đề xuất mới.</StatusMessage> : null}
    {state === "applying" ? <StatusMessage>Đề xuất đang được xử lý.</StatusMessage> : null}
    {!actionID || !context ? <StatusMessage>Đề xuất ngân sách chưa có liên kết hành động để xác nhận. Hãy yêu cầu trợ lý tạo đề xuất mới.</StatusMessage> : null}
    {actionID && context && !readonly ? <>
      {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      <BaseButton variant="secondary" size="sm" loading={saving} disabled={saving} onClick={() => void confirm()}>{isUpdate ? "Xác nhận cập nhật ngân sách" : "Xác nhận tạo ngân sách"}</BaseButton>
    </> : null}
  </SurfaceCard>;
}

type GenericAction = "create_transaction" | "update_transaction" | "delete_transaction" | "recategorize_transaction" | "transfer_wallet" | "create_category" | "update_category";

/** Native `AssistantActionProposal.copy` wording for the one card shared by the
 *  transaction, transfer and category proposals. */
const GENERIC_ACTION_COPY: Record<GenericAction, { title: string; subtitle: string; confirm: string; destructive: boolean }> = {
  create_transaction: { title: "Giao dịch mới", subtitle: "Thêm vào sổ", confirm: "Xác nhận thêm giao dịch", destructive: false },
  update_transaction: { title: "Sửa giao dịch", subtitle: "Thay thế nội dung giao dịch", confirm: "Xác nhận sửa giao dịch", destructive: false },
  delete_transaction: { title: "Xóa giao dịch", subtitle: "Không thể hoàn tác", confirm: "Xác nhận xóa giao dịch", destructive: true },
  recategorize_transaction: { title: "Đổi danh mục", subtitle: "Giao dịch hiện có", confirm: "Xác nhận đổi danh mục", destructive: false },
  transfer_wallet: { title: "Chuyển tiền giữa ví", subtitle: "Hai ví đổi số dư", confirm: "Xác nhận chuyển tiền", destructive: false },
  create_category: { title: "Danh mục mới", subtitle: "Thêm danh mục", confirm: "Xác nhận tạo danh mục", destructive: false },
  update_category: { title: "Sửa danh mục", subtitle: "Cập nhật danh mục", confirm: "Xác nhận sửa danh mục", destructive: false },
};

type OptionalFieldState = "omitted" | "clear" | "set";

type GenericProposal = {
  action: GenericAction;
  name: string;
  typeRaw: string;
  amount: number | null;
  transactionID: string;
  categoryID: string;
  walletID: string;
  sourceWalletID: string;
  destinationWalletID: string;
  occurredAt: string;
  note: string;
  noteState: OptionalFieldState;
  includedInReports: boolean | null;
  parentID: string;
  parentState: OptionalFieldState;
  walletIDsCount: number;
  walletScopeState: OptionalFieldState;
  iconKey: string;
};

function rfc3339Instant(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime());
}

/** Only a well-formed persisted proposal with an allowlisted action may render
 *  a review card. The browser never repairs or invents proposal fields, and a
 *  versioned edit always carries its expected_version. */
function decodedGenericProposal(view: UnknownRecord): GenericProposal | null {
  const action = stringValue(view.action).trim();
  if (!(action === "create_transaction" || action === "update_transaction" || action === "delete_transaction" || action === "recategorize_transaction" || action === "transfer_wallet" || action === "create_category" || action === "update_category")) return null;
  const rawNote = view.note;
  const noteText = typeof rawNote === "string" ? rawNote : "";
  const noteState: OptionalFieldState = typeof rawNote === "string"
    ? (rawNote.trim() === "" ? (action === "update_transaction" ? "clear" : "omitted") : "set")
    : "omitted";
  const includedInReports = typeof view.included_in_reports === "boolean" ? view.included_in_reports : null;
  const rawParent = view.parent_id;
  const parentID = typeof rawParent === "string" ? rawParent.trim() : "";
  const parentState: OptionalFieldState = typeof rawParent === "string"
    ? (parentID === "" ? (action === "update_category" ? "clear" : "omitted") : "set")
    : "omitted";
  const rawWalletIDs = view.wallet_ids;
  let walletIDsCount = 0;
  let walletScopeState: OptionalFieldState = "omitted";
  if (Array.isArray(rawWalletIDs)) {
    const validWallets = rawWalletIDs.filter((item): item is string => typeof item === "string" && item.trim() !== "");
    walletIDsCount = validWallets.length;
    if (walletIDsCount > 0) walletScopeState = "set";
    else if (action === "update_category") walletScopeState = "clear";
  }
  const iconKey = stringValue(view.icon_key).trim();
  const proposal: GenericProposal = {
    action,
    name: stringValue(view.name).trim(),
    typeRaw: stringValue(view.type) || stringValue(view.kind),
    amount: numberValue(view.amount),
    transactionID: stringValue(view.transaction_id).trim(),
    categoryID: stringValue(view.category_id).trim(),
    walletID: stringValue(view.wallet_id).trim(),
    sourceWalletID: stringValue(view.source_wallet_id).trim(),
    destinationWalletID: stringValue(view.destination_wallet_id).trim(),
    occurredAt: stringValue(view.occurred_at).trim(),
    note: noteText,
    noteState,
    includedInReports,
    parentID,
    parentState,
    walletIDsCount,
    walletScopeState,
    iconKey,
  };
  const expectedVersion = numberValue(view.expected_version);
  const ownsVersion = expectedVersion !== null && expectedVersion >= 1;
  // The Go proposal tools keep smaller tool-valid shapes actionable here:
  // occurred_at is optional on create/update/transfer (create/transfer default
  // to now; update preserves the existing transaction instant) and a category
  // kind may be "debt". The canonical transaction handler requires category_id
  // on create/update, so this card requires it too and never offers a confirm
  // it cannot execute.
  const instantOptional = proposal.occurredAt === "" || rfc3339Instant(proposal.occurredAt);
  const categoryKindOk = proposal.typeRaw === "income" || proposal.typeRaw === "expense" || proposal.typeRaw === "debt";
  const ordinaryTransactionFields = !!proposal.walletID
    && !!proposal.categoryID
    && (proposal.typeRaw === "income" || proposal.typeRaw === "expense")
    && proposal.amount !== null
    && proposal.amount > 0
    && instantOptional;
  switch (action) {
    case "create_transaction":
      return ordinaryTransactionFields ? proposal : null;
    case "update_transaction":
      return !!proposal.transactionID && ownsVersion && ordinaryTransactionFields ? proposal : null;
    case "delete_transaction":
      return !!proposal.transactionID && ownsVersion ? proposal : null;
    case "recategorize_transaction":
      return !!proposal.transactionID && !!proposal.categoryID && ownsVersion ? proposal : null;
    case "transfer_wallet":
      return !!proposal.sourceWalletID && !!proposal.destinationWalletID && proposal.sourceWalletID !== proposal.destinationWalletID && proposal.amount !== null && proposal.amount > 0 && instantOptional ? proposal : null;
    case "create_category":
      return !!proposal.name && proposal.name.length <= 200 && categoryKindOk ? proposal : null;
    case "update_category":
      return !!proposal.categoryID && !!proposal.name && proposal.name.length <= 200 && categoryKindOk && ownsVersion ? proposal : null;
  }
}

function sameInstant(left: string, right: string): boolean {
  const a = new Date(left);
  const b = new Date(right);
  if (!Number.isNaN(a.getTime()) && !Number.isNaN(b.getTime())) return a.getTime() === b.getTime();
  return left === right;
}

function transactionResourceMatches(value: unknown, proposal: GenericProposal, ownerID: string): boolean {
  const row = record(value);
  if (!row) return false;
  const id = stringValue(row.id).trim();
  if (!id) return false;
  if ((proposal.action === "update_transaction" || proposal.action === "recategorize_transaction") && id !== proposal.transactionID) return false;
  if (stringValue(row.owner_id) !== ownerID) return false;
  if (proposal.walletID && stringValue(row.wallet_id) !== proposal.walletID) return false;
  if (proposal.categoryID && stringValue(row.category_id) !== proposal.categoryID) return false;
  if (numberValue(row.amount) === null || proposal.amount !== null && numberValue(row.amount) !== proposal.amount) return false;
  if (proposal.typeRaw && stringValue(row.type) !== proposal.typeRaw) return false;
  // An absent proposal instant preserves the row instant on update (or defaults
  // to now on create), so the resource date is compared only when proposed.
  if (proposal.occurredAt && proposal.action !== "recategorize_transaction" && !sameInstant(stringValue(row.occurred_at), proposal.occurredAt)) return false;
  if (proposal.action === "update_transaction") {
    if (proposal.noteState === "clear" && stringValue(row.note).trim() !== "") return false;
    if (proposal.noteState === "set" && stringValue(row.note).trim() !== proposal.note.trim()) return false;
    if (proposal.includedInReports !== null && typeof row.included_in_reports === "boolean" && row.included_in_reports !== proposal.includedInReports) return false;
  }
  return true;
}

/** A transfer first dispatch returns the two created rows; they are one proof
 *  only when they share a transfer id and the proposed source/destination
 *  wallets and amount. */
function transferRowsMatch(value: unknown, proposal: GenericProposal, ownerID: string): boolean {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const rows = value.map(record).filter((row): row is UnknownRecord => row !== null);
  if (rows.length !== 2) return false;
  const [first, second] = rows;
  const transferID = stringValue(first.transfer_id).trim();
  if (!transferID || transferID !== stringValue(second.transfer_id).trim()) return false;
  const source = rows.find(row => stringValue(row.type) === "expense");
  const destination = rows.find(row => stringValue(row.type) === "income");
  if (!source || !destination) return false;
  if (stringValue(source.wallet_id) !== proposal.sourceWalletID || stringValue(destination.wallet_id) !== proposal.destinationWalletID) return false;
  if (rows.some(row => stringValue(row.owner_id) !== ownerID || numberValue(row.amount) !== proposal.amount)) return false;
  return true;
}

function categoryResourceMatches(value: unknown, proposal: GenericProposal, ownerID: string): boolean {
  const row = record(value);
  if (!row) return false;
  const id = stringValue(row.id).trim();
  if (!id) return false;
  if ((proposal.action === "update_category") && id !== proposal.categoryID) return false;
  // First-dispatch category proof needs owner evidence: a resource without a
  // matching owner_id is never proof of this owner's confirmed category.
  const owner = stringValue(row.owner_id).trim();
  if (!owner || owner !== ownerID) return false;
  if (stringValue(row.name) !== proposal.name || stringValue(row.kind) !== proposal.typeRaw) return false;
  if (proposal.action === "update_category") {
    if (proposal.parentState === "clear" && stringValue(row.parent_id).trim() !== "") return false;
    if (proposal.parentState === "set" && stringValue(row.parent_id).trim() !== proposal.parentID) return false;
    if (proposal.walletScopeState === "clear" && Array.isArray(row.wallet_ids) && row.wallet_ids.length !== 0) return false;
    if (proposal.iconKey && stringValue(row.icon_key).trim() !== proposal.iconKey) return false;
  }
  return true;
}

/** The first server dispatch returns the canonical domain handler result, not
 *  an action status, so success needs action-specific evidence. Delete is
 *  proven only by the observed HTTP 204; an empty 2xx body is never proof. */
function genericConfirmProof(body: unknown, httpStatus: number, proposal: GenericProposal, ownerID: string): boolean {
  switch (proposal.action) {
    case "delete_transaction":
      return httpStatus === 204;
    case "transfer_wallet":
      return transferRowsMatch(body, proposal, ownerID);
    case "create_category":
    case "update_category":
      return categoryResourceMatches(body, proposal, ownerID);
    default:
      return transactionResourceMatches(body, proposal, ownerID);
  }
}

/** Native `AssistantActionProposal.rows`: only present proposal fields (and
 *  explicit clears on updates) become detail rows, with generic wallet/category
 *  references and the shared mask. Omitted update fields preserve existing DB
 *  values and stay hidden. */
function genericProposalRows(proposal: GenericProposal, masked: boolean): { label: string; value: string; emphasized: boolean }[] {
  const rows: { label: string; value: string; emphasized: boolean }[] = [];
  if (proposal.name) rows.push({ label: "Tên", value: proposal.name, emphasized: true });
  if (proposal.typeRaw) rows.push({ label: "Loại", value: proposal.typeRaw === "income" ? "Thu" : proposal.typeRaw === "expense" ? "Chi" : proposal.typeRaw, emphasized: false });
  if (proposal.amount !== null) rows.push({ label: "Số tiền", value: money(proposal.amount, masked), emphasized: true });
  if (proposal.occurredAt) rows.push({ label: "Thời điểm", value: proposal.occurredAt, emphasized: false });
  if (proposal.sourceWalletID) rows.push({ label: "Từ ví", value: "Ví nguồn đã chọn", emphasized: false });
  if (proposal.destinationWalletID) rows.push({ label: "Đến ví", value: "Ví đích đã chọn", emphasized: false });
  if (proposal.walletID) rows.push({ label: "Ví", value: "Ví đã chọn", emphasized: false });
  if (proposal.categoryID) rows.push({ label: "Danh mục", value: "Danh mục đã chọn", emphasized: false });
  if (proposal.parentState === "clear") rows.push({ label: "Nhóm cha", value: "Bỏ nhóm cha", emphasized: false });
  else if (proposal.parentState === "set") rows.push({ label: "Nhóm cha", value: "Danh mục cha đã chọn", emphasized: false });
  if (proposal.walletScopeState === "clear") rows.push({ label: "Ví áp dụng", value: "Tất cả ví (bỏ giới hạn)", emphasized: false });
  else if (proposal.walletScopeState === "set") rows.push({ label: "Ví áp dụng", value: `${proposal.walletIDsCount} ví đã chọn`, emphasized: false });
  if (proposal.iconKey) rows.push({ label: "Biểu tượng", value: proposal.iconKey, emphasized: false });
  if (proposal.noteState === "clear") rows.push({ label: "Ghi chú", value: "Xóa ghi chú", emphasized: false });
  else if (proposal.noteState === "set") rows.push({ label: "Ghi chú", value: proposal.note, emphasized: false });
  if (proposal.action === "update_transaction" && proposal.includedInReports !== null) {
    rows.push({ label: "Tính vào báo cáo", value: proposal.includedInReports ? "Có" : "Không", emphasized: false });
  }
  if (rows.length === 0 && proposal.transactionID) rows.push({ label: "Giao dịch", value: "Giao dịch đã chọn", emphasized: false });
  return rows;
}

/** The canonical transaction handler rejects a create/update without a
 *  category with HTTP 400, so an older persisted proposal missing that
 *  required field gets its own readable explanation instead of a generic
 *  malformed message; it never promises a working confirmation. */
function missingRequiredCategoryExplanation(view: UnknownRecord): string {
  const action = stringValue(view.action).trim();
  if (action !== "create_transaction" && action !== "update_transaction") return "";
  if (stringValue(view.category_id).trim()) return "";
  const wallet = stringValue(view.wallet_id).trim();
  const type = stringValue(view.type).trim();
  const amount = numberValue(view.amount);
  if (!wallet || type !== "income" && type !== "expense" || amount === null || amount <= 0) return "";
  return "Đề xuất thiếu danh mục bắt buộc nên không thể xác nhận. Hãy yêu cầu trợ lý tạo đề xuất có danh mục.";
}

function GenericActionConfirmation({ view, masked, ownerID }: { view: UnknownRecord; masked: boolean; ownerID: string }) {
  const proposal = decodedGenericProposal(view);
  if (!proposal) return <SurfaceCard tone="danger" padding="sm"><Text tone="danger">{missingRequiredCategoryExplanation(view) || "Đề xuất chưa đủ dữ liệu để xác nhận."}</Text></SurfaceCard>;
  return <GenericActionConfirmationCard view={view} proposal={proposal} masked={masked} ownerID={ownerID} />;
}

function GenericActionConfirmationCard({ view, proposal, masked, ownerID }: { view: UnknownRecord; proposal: GenericProposal; masked: boolean; ownerID: string }) {
  const state = jarActionState(view);
  const copy = GENERIC_ACTION_COPY[proposal.action];
  const rows = genericProposalRows(proposal, masked);
  const [saving, setSaving] = useState(false);
  const [applied, setApplied] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const actionID = jarActionID(view);
  const context = jarActionContext(view);
  const isApplied = applied || state === "applied";
  const readonly = isApplied || rejected || state === "unavailable" || state === "applying";

  const confirm = async (): Promise<void> => {
    if (saving || inFlight.current || readonly) return;
    if (!actionID || !context) {
      setError("Đề xuất chưa đủ dữ liệu để xác nhận.");
      return;
    }
    // Bind the whole confirm flow to the session that exists at the first
    // click: the request Bearer and every post-await check use this snapshot,
    // so a cross-owner handoff or a same-owner re-login can never finish the
    // old session's persisted action.
    const identity = captureSessionIdentity(ownerID);
    if (!identity) {
      setError("Phiên đăng nhập đã thay đổi. Vui lòng mở lại cuộc trò chuyện.");
      return;
    }
    const stopIfSessionChanged = (): boolean => {
      if (sessionIdentityCurrent(identity)) return false;
      // A same-owner token rotation keeps this card mounted, so explain why
      // the confirm stopped. A cross-owner handoff unmounted it and must
      // paint nothing.
      if (readSession()?.user.id === ownerID) setError("Phiên đăng nhập đã thay đổi. Vui lòng thử lại.");
      return true;
    };
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const observed = await confirmAdvisorActionObserved(actionID, { conversation_id: context.conversationID, generation: context.generation }, identity.token);
      if (stopIfSessionChanged()) return;
      const root = record(observed.body);
      const status = root ? stringValue(root.status).trim().toLowerCase() : "";
      // A replay returns `status:"applied"`; a rejected or unknown status is
      // never proof of success. An empty status is the first dispatch, whose
      // domain resource must satisfy action-specific evidence before the card
      // may paint success.
      if (status === "applied") {
        setApplied(true);
        return;
      }
      if (status === "rejected") {
        setRejected(true);
        return;
      }
      if (!genericConfirmProof(observed.body, observed.httpStatus, proposal, identity.ownerID)) {
        setError(status ? `Đề xuất chưa được áp dụng (trạng thái: ${status}). Tải lại lịch sử trò chuyện để xem trạng thái mới nhất.` : "Đề xuất chưa được áp dụng. Tải lại lịch sử trò chuyện để xem trạng thái mới nhất.");
        return;
      }
      setApplied(true);
    } catch (caught) {
      if (stopIfSessionChanged()) return;
      const detail = caught instanceof Error ? caught.message : "";
      const guidance = "Không thể xác nhận đề xuất. Thử lại sẽ không tạo mới; nếu đề xuất đã áp dụng, tải lại lịch sử trò chuyện để xem kết quả.";
      setError(detail ? `${guidance} Chi tiết: ${detail}` : guidance);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return <SurfaceCard padding="sm" className="space-y-2" role="group" aria-label={copy.title}>
    <Heading as="h3" size="field">{copy.title}</Heading>
    <Text size="micro" tone="secondary">{copy.subtitle}</Text>
    <div className="space-y-1">
      {/* Layout-only wrap classes: proposal names and notes may be long unbroken
          strings, so the value column may shrink and break anywhere instead of
          stretching the transcript at 375 px. */}
      {rows.map(row => <div className="flex min-w-0 items-center justify-between gap-2" key={row.label}>
        <Text size="xs" tone="secondary" className="shrink-0">{row.label}</Text>
        <Text size="xs" className="min-w-0 break-all text-left" numeric={row.label === "Số tiền" || undefined} weight={row.emphasized ? "semibold" : "normal"}>{row.value}</Text>
      </div>)}
    </div>
    {copy.destructive ? <StatusMessage tone="danger">Giao dịch sẽ bị xóa khỏi sổ và số dư ví thay đổi.</StatusMessage> : null}
    {isApplied ? <StatusMessage tone="success">Đã thực hiện sau khi bạn xác nhận.</StatusMessage> : null}
    {rejected ? <StatusMessage tone="danger">Đề xuất đã bị từ chối hoặc không còn hiệu lực. Tải lại lịch sử trò chuyện để xem trạng thái mới nhất.</StatusMessage> : null}
    {state === "unavailable" && !rejected ? <StatusMessage>Đề xuất này không còn hiệu lực. Hãy yêu cầu trợ lý tạo đề xuất mới.</StatusMessage> : null}
    {state === "applying" ? <StatusMessage>Đề xuất đang được xử lý.</StatusMessage> : null}
    {!actionID || !context ? <StatusMessage>Đề xuất chưa có liên kết hành động để xác nhận. Hãy yêu cầu trợ lý tạo đề xuất mới.</StatusMessage> : null}
    {actionID && context && !readonly ? <>
      {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      <BaseButton variant={copy.destructive ? "danger" : "secondary"} size="sm" loading={saving} disabled={saving} onClick={() => void confirm()}>{copy.confirm}</BaseButton>
    </> : null}
  </SurfaceCard>;
}


function Metric({ label, value, masked, format = "money" }: { label: string; value: unknown; masked: boolean; format?: "money" | "count" }) {
  return <div className="rounded-lg bg-row p-2"><Text size="micro" tone="secondary">{label}</Text><Text size="sm" weight="bold" numeric>{format === "count" ? count(value, masked) : money(value, masked)}{format === "money" && value !== null ? "" : ""}</Text></div>;
}

export function FinanceAssistantPartAction({ label, onClick }: { label: string; onClick?: () => void }) {
  return <BaseButton variant="secondary" size="sm" onClick={onClick}>{label}</BaseButton>;
}
