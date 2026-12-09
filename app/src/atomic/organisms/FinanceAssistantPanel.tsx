import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { BaseButton } from "../atoms/BaseButton";
import { Heading } from "../atoms/Heading";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { AssistantComposer } from "../molecules/AssistantComposer";
import { FinanceAssistantPart } from "../molecules/FinanceAssistantPart";
import { FinanceAssistantMarkdown } from "../molecules/FinanceAssistantMarkdown";
import { fetchAdvisorCapabilities, fetchAdvisorMessages, fetchAdvisorOverview, followAdvisorRun, mergeAdvisorMessages, submitAdvisorMessageAsync, type AdvisorMessage, type AdvisorOverview, type AdvisorPart } from "../../services/aiAdvisor";
import { ApiError } from "../../services/api";
import { readSession } from "../../services/auth";
import { fetchJarMonth } from "../../services/jars";
import { assistantHandoffIndicator, assistantHandoffPrompt, clearAssistantHandoffBinding, readBoundAssistantHandoff, type AssistantHandoff } from "../../services/assistantHandoff";
import { OWNER_SCOPE_KINDS, legacyAdvisorConversationKey, readOwnerScopedString, writeOwnerScopedString } from "../../services/ownerScopedStorage";
import { createWallet, type WalletInput } from "../../services/wallets";

type SessionIdentity = { ownerID: string; sessionInstanceID: string; token: string };
type HandoffState = { handoff: AssistantHandoff | null; identity: SessionIdentity | null; prompt: string; jarName: string | null; checking: boolean; error: string };

/** Capture the exact login instance (owner plus the persisted client-only
 *  session id) that owns this handoff. Access-token rotation keeps the same
 *  instance; a same-owner re-login, owner switch or logout does not. */
function captureSessionIdentity(ownerID: string): SessionIdentity | null {
  const session = readSession();
  if (!session || !ownerID || session.user.id !== ownerID || !session.token || !session.sessionInstanceID) return null;
  return { ownerID: session.user.id, sessionInstanceID: session.sessionInstanceID, token: session.token };
}

function sessionIdentityCurrent(identity: SessionIdentity): boolean {
  const session = readSession();
  return !!session
    && session.user.id === identity.ownerID
    && session.sessionInstanceID === identity.sessionInstanceID;
}

function initialHandoffState(handoff: AssistantHandoff | null, ownerID: string): HandoffState {
  const bound = readBoundAssistantHandoff(handoff);
  return {
    handoff: bound,
    identity: bound ? captureSessionIdentity(ownerID) : null,
    prompt: bound ? assistantHandoffPrompt() : "",
    jarName: null,
    checking: Boolean(bound),
    error: "",
  };
}

const HIDDEN_CONTEXT_PART_TYPES = new Set(["jar_context", "report_context"]);
function isHiddenContextPart(part: AdvisorPart): boolean {
  return HIDDEN_CONTEXT_PART_TYPES.has(part.type) || part.type.endsWith("_context");
}

export function FinanceAssistantPanel({ ownerID, masked = false, handoff = null }: { ownerID: string; masked?: boolean; handoff?: AssistantHandoff | null }) {
  // Remounting by owner is the cheapest hard boundary: no conversation id,
  // messages or in-flight run state from a previous owner can paint.
  return <FinanceAssistantConversation key={ownerID} ownerID={ownerID} masked={masked} handoff={handoff} />;
}

function readConversationID(ownerID: string): string {
  return readOwnerScopedString(OWNER_SCOPE_KINDS.ADVISOR_CONVERSATION, ownerID, {
    legacyKeys: [legacyAdvisorConversationKey(ownerID)],
  })?.trim() ?? "";
}

function FinanceAssistantConversation({ ownerID, masked, handoff }: { ownerID: string; masked: boolean; handoff: AssistantHandoff | null }) {
  const navigate = useNavigate();
  const [messages, setMessages] = useState<AdvisorMessage[]>([]);
  const [overview, setOverview] = useState<AdvisorOverview | null>(null);
  const [handoffState, setHandoffState] = useState<HandoffState>(() => initialHandoffState(handoff, ownerID));
  const [text, setText] = useState(() => handoffState.prompt);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [runStatus, setRunStatus] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState("");
  const [conversationID, setConversationID] = useState(() => readConversationID(ownerID));
  const streamAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([fetchAdvisorCapabilities(), conversationID ? fetchAdvisorMessages(conversationID) : Promise.resolve([]), fetchAdvisorOverview()])
      .then(([capabilities, history, summary]) => {
        if (cancelled) return;
        setEnabled(capabilities.enabled);
        setMessages(history);
        setHasOlder(history.length === 50);
        setOverview(summary);
        setError("");
      })
      .catch(caught => { if (!cancelled) setError(caught instanceof Error ? caught.message : "Không thể tải trợ lý tài chính"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; streamAbort.current?.abort(); };
  }, [conversationID]);

  // The server remains the source of truth for owner/month/jar validity. This
  // pre-flight check only clears a stale or inactive handoff before it can be
  // sent; it never reveals a jar name, amount or note.
  useEffect(() => {
    const bound = handoffState.handoff;
    const identity = handoffState.identity;
    if (!bound || !identity) return;
    let cancelled = false;
    const expectedPrompt = assistantHandoffPrompt();
    const clearStale = (message: string) => {
      clearAssistantHandoffBinding();
      setHandoffState({ handoff: null, identity: null, prompt: "", jarName: null, checking: false, error: message });
      setText(current => current === expectedPrompt ? "" : current);
      void navigate({ to: "/assistant", search: {}, replace: true });
    };
    void fetchJarMonth(bound.month)
      .then((value) => {
        if (cancelled) return;
        if (!sessionIdentityCurrent(identity) || readSession()?.user.id !== ownerID) {
          clearStale("Phiên đăng nhập đã thay đổi. Vui lòng chọn lại hũ từ trang Hũ.");
          return;
        }
        const activeJar = value.items.find(item => item.jar_id === bound.jarID && item.active);
        if (!activeJar) {
          clearStale("Ngữ cảnh hũ không còn khả dụng. Vui lòng chọn lại từ trang Hũ.");
          return;
        }
        setHandoffState(current => current.handoff ? { ...current, jarName: activeJar.name, checking: false } : current);
      })
      .catch(() => {
        if (cancelled) return;
        clearStale("Không kiểm tra được ngữ cảnh hũ. Bạn vẫn có thể gửi câu hỏi không kèm ngữ cảnh.");
      });
    return () => { cancelled = true; };
  }, [handoffState.handoff, handoffState.identity, ownerID, navigate]);

  const removeHandoff = (message = ""): void => {
    const expectedPrompt = handoffState.handoff ? assistantHandoffPrompt() : handoffState.prompt;
    clearAssistantHandoffBinding();
    setHandoffState({ handoff: null, identity: null, prompt: "", jarName: null, checking: false, error: message });
    setText(current => current === expectedPrompt ? "" : current);
    void navigate({ to: "/assistant", search: {}, replace: true });
  };

  const suggestions = useMemo(() => ["Tháng này tôi tiêu thế nào?", "Tìm các giao dịch trên 200.000đ", "So sánh chi tiêu với tháng trước"], []);

  const reloadHistory = async (): Promise<void> => {
    if (!conversationID) return;
    try {
      const history = await fetchAdvisorMessages(conversationID);
      setMessages(history);
      setHasOlder(history.length === 50);
      setError("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Không thể tải lại lịch sử");
    }
  };

  const loadOlder = async (): Promise<void> => {
    const first = messages[0];
    if (!conversationID || !first || loadingOlder || !hasOlder) return;
    setLoadingOlder(true);
    try {
      const older = await fetchAdvisorMessages(conversationID, first.seq);
      setMessages(current => mergeAdvisorMessages(current, older));
      setHasOlder(older.length === 50);
      setError("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Không thể tải tin cũ");
    } finally {
      setLoadingOlder(false);
    }
  };

  const submit = async (): Promise<void> => {
    const value = text.trim();
    if (!value || sending || !enabled) return;
    const identity = captureSessionIdentity(ownerID);
    if (!identity) {
      removeHandoff("Phiên đăng nhập đã thay đổi. Vui lòng chọn lại hũ từ trang Hũ.");
      return;
    }
    const activeHandoff = handoffState.handoff;
    if (activeHandoff) {
      const boundIdentity = handoffState.identity;
      const sameSession = !!boundIdentity
        && sessionIdentityCurrent(boundIdentity)
        && boundIdentity.sessionInstanceID === identity.sessionInstanceID;
      if (!sameSession) {
        removeHandoff("Phiên đăng nhập đã thay đổi. Vui lòng chọn lại hũ từ trang Hũ.");
        return;
      }
    }
    const sessionStillCurrent = (): boolean => sessionIdentityCurrent(identity) && readSession()?.user.id === ownerID;
    let controller: AbortController | null = null;
    setSending(true);
    setError("");
    try {
      streamAbort.current?.abort();
      const activeController = new AbortController();
      controller = activeController;
      streamAbort.current = activeController;
      const result = await submitAdvisorMessageAsync({
        client_request_id: crypto.randomUUID(),
        text: value,
        ...(activeHandoff ? { jar_context: { month: activeHandoff.month, jar_id: activeHandoff.jarID } } : {}),
      }, identity.token);
      // A late owner switch or same-owner re-login must not paint this response
      // under the new session. The request itself used the captured owner token.
      if (!sessionStillCurrent()) return;
      if (activeHandoff) removeHandoff();
      writeOwnerScopedString(OWNER_SCOPE_KINDS.ADVISOR_CONVERSATION, result.conversation_id, ownerID);
      setConversationID(result.conversation_id);
      setText("");
      const history = await fetchAdvisorMessages(result.conversation_id);
      if (!sessionStillCurrent()) return;
      setMessages(history);
      setHasOlder(history.length === 50);
      setRunStatus("Đang xử lý…");
      await followAdvisorRun(result.run_id, event => {
        if (!sessionStillCurrent()) return;
        if (event.type === "run.started" || event.type === "run.progress") setRunStatus("Đang xử lý…");
        if (event.type === "run.failed" || event.type === "run.cancelled" || event.type === "run.interrupted") setRunStatus("Trợ lý chưa hoàn tất câu trả lời.");
      }, activeController.signal, identity);
      if (!sessionStillCurrent()) return;
      const completed = await fetchAdvisorMessages(result.conversation_id);
      if (!sessionStillCurrent()) return;
      setMessages(completed);
      setHasOlder(completed.length === 50);
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") return;
      if (!sessionStillCurrent()) return;
      if (activeHandoff && caught instanceof ApiError && caught.status === 404) {
        removeHandoff("Ngữ cảnh hũ không còn khả dụng. Vui lòng chọn lại từ trang Hũ.");
        return;
      }
      setError(caught instanceof Error ? caught.message : "Không thể gửi câu hỏi");
    } finally {
      if (controller && streamAbort.current === controller) {
        setSending(false);
        setRunStatus("");
        streamAbort.current = null;
      }
    }
  };

  const confirmWalletCreation = async (input: WalletInput): Promise<void> => {
    await createWallet(input);
  };

  if (loading) return <div className="space-y-3 p-4"><Text tone="secondary">Đang tải Finance Assistant...</Text></div>;

  return <div className="flex min-h-[calc(100vh-8rem)] flex-col gap-3 p-4 pb-24">
    <div className="flex items-start justify-between gap-3">
      <div><Heading as="h2" size="section">Finance Assistant</Heading><Text tone="secondary" size="xs">Hỏi đáp trên dữ liệu tài chính thật · đọc và đề xuất có xác nhận</Text></div>
      {messages.length ? <div className="flex items-center gap-2">{hasOlder ? <BaseButton variant="ghost" size="sm" loading={loadingOlder} onClick={() => void loadOlder()}>Tải tin cũ</BaseButton> : null}<BaseButton variant="ghost" size="sm" onClick={() => void reloadHistory()}>Tải lại lịch sử</BaseButton></div> : null}
    </div>
    {handoffState.handoff ? <SurfaceCard tone="muted" padding="sm" className="flex items-start justify-between gap-2" role="status" aria-label="Ngữ cảnh hũ">
      <div className="min-w-0">
        <Text weight="semibold" size="sm">Ngữ cảnh Hũ</Text>
        <Text size="xs" tone="secondary">{handoffState.checking ? "Đang kiểm tra ngữ cảnh hũ..." : assistantHandoffIndicator(handoffState.handoff, masked, handoffState.jarName)}</Text>
      </div>
      <BaseButton variant="ghost" size="sm" aria-label="Bỏ ngữ cảnh hũ" disabled={sending} onClick={() => removeHandoff()}>Bỏ</BaseButton>
    </SurfaceCard> : null}
    {handoffState.error ? <StatusMessage tone="danger">{handoffState.error}</StatusMessage> : null}
    {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
    {overview ? <FinanceAssistantPart type={overview.view_kind} data={{ view: overview.view, source: overview.source }} masked={masked} ownerID={ownerID} onCreateWallet={confirmWalletCreation} /> : null}
    {!enabled ? <SurfaceCard tone="muted" padding="md"><Text>Trợ lý chưa được bật hoặc chưa cấu hình nhà cung cấp AI.</Text></SurfaceCard> : null}
    {!messages.length ? <SurfaceCard padding="md" className="space-y-3"><Text weight="semibold">Bạn có thể hỏi</Text><div className="flex flex-wrap gap-2">{suggestions.map(suggestion => <BaseButton key={suggestion} variant="secondary" size="sm" onClick={() => setText(suggestion)}>{suggestion}</BaseButton>)}</div></SurfaceCard> : null}
    <div className="flex flex-1 flex-col gap-2" aria-live="polite">{messages.map(message => <SurfaceCard key={message.id} padding="sm" tone={message.role === "user" ? "muted" : "default"} className={message.role === "user" ? "ml-8" : "mr-8"}><div className="space-y-2">{message.parts.filter(part => !isHiddenContextPart(part)).map((part, index) => part.type === "text" ? (masked ? <Text key={`${message.id}-text-${index}`} weight={message.role === "assistant" ? "normal" : "semibold"}>Nội dung ẩn khi bật chế độ che số dư.</Text> : message.role === "assistant" ? <FinanceAssistantMarkdown key={`${message.id}-text-${index}`} content={part.text ?? ""} /> : <Text key={`${message.id}-text-${index}`} weight="semibold">{part.text}</Text>) : <FinanceAssistantPart key={`${message.id}-${part.type}-${index}`} type={part.type} data={part.data} masked={masked} ownerID={ownerID} onCreateWallet={confirmWalletCreation} />)}</div></SurfaceCard>)}</div>
    {runStatus ? <Text role="status" tone="secondary">{runStatus}</Text> : null}
    <AssistantComposer mode="advisor" text={text} files={[]} disabled={!enabled} uploadDisabled loading={sending} canSend={!!text.trim()} hint="Không có thao tác ngân hàng hoặc thanh toán; đề xuất tạo ví cần bạn xác nhận." onTextChange={setText} onFiles={() => undefined} onClearFiles={() => undefined} onSubmit={() => void submit()} />
  </div>;
}
