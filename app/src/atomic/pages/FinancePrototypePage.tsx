import { StatusMessage } from "../atoms/StatusMessage";
import { Text } from "../atoms/Text";
import { BaseButton } from "../atoms/BaseButton";
import { BaseTextInput, FormField } from "../atoms/FormField";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { AccountPanel } from "../organisms/AccountPanel";
import { QuickAddQueueStatus } from "../organisms/QuickAddQueueStatus";
import { ObligationsPanel } from "../organisms/ObligationsPanel";
import { BudgetsPanel } from "../organisms/BudgetsPanel";
import { OverviewPanel } from "../organisms/OverviewPanel";
import { QuickAddSheet } from "../organisms/QuickAddSheet";
import { AiEntrySheet } from "../organisms/AiEntrySheet";
import { ReportsPanel } from "../organisms/ReportsPanel";
import { RecurringPanel } from "../organisms/RecurringPanel";
import { TravelModePanel } from "../organisms/TravelModePanel";
import { PortfolioPanel } from "../organisms/PortfolioPanel";
import { TransactionsPanel } from "../organisms/TransactionsPanel";
import { GroupManagementPanel } from "../organisms/GroupManagementPanel";
import { GroupEditorPage } from "../organisms/GroupEditorPage";
import { WalletManagementPanel } from "../organisms/WalletManagementPanel";
import { WalletDetailRoutePanel, walletDetailIDFromPath } from "../organisms/WalletDetailRoutePanel";
import { JarManagementPanel } from "../organisms/JarManagementPanel";
import { MonthDetailPanel } from "../organisms/MonthDetailPanel";
import { FeedbackPanel } from "../organisms/FeedbackPanel";
import { FinanceAssistantPanel } from "../organisms/FinanceAssistantPanel";
import { CreditLedgerPanel } from "../organisms/CreditLedgerPanel";
import { NotificationsPanel } from "../organisms/NotificationsPanel";
import { BankNotificationImportsPanel } from "../organisms/BankNotificationImportsPanel";
import { ApiKeysPanel } from "../organisms/ApiKeysPanel";
import { SettingsPanel } from "../organisms/SettingsPanel";
import { MobileAppShell } from "../templates/MobileAppShell";
import { PageBackHeader } from "../molecules/PageBackHeader";
import { APP_CONFIG, APP_ROUTES, API_ROUTES } from "../../config/app";
import { AccountTimezoneProvider, DEFAULT_ACCOUNT_TIMEZONE } from "../../services/AccountTimezoneContext";
import { openOfflineOutbox, type OfflineOutboxRow } from "../../services/offlineOutbox";
import { isCanonicalLowercaseUuid } from "../../services/clientTransactionId";
import { resolveClientTimezone } from "../../services/accountTime";
import { reportMonthFromSearch } from "../../services/reportPeriod";
import { parseAssistantHandoff } from "../../services/assistantHandoff";
import { ApiError } from "../../services/api";
import {
  clearSession,
  extractFixtureLoginFromQueryParams,
  fetchHome,
  fetchProfile,
  initializeAccountTimezone,
  getStoredToken,
  HomeOutput,
  isAuthCallbackPath,
  loginWithPassword,
  loginWithGoogleCode,
  loginWithGoogleFixture,
  logoutSession,
  readSession,
  writeSession,
  type AuthSession,
  type LoginOutput,
  type UserProfile,
} from "../../services/auth";
import {
  emptyQuickAddQueueSnapshot,
  holdQuickAddOwnerAtAuthBoundary,
  openQuickAddQueueLifecycle,
  type QuickAddQueueLifecycle,
} from "../../services/quickAddQueueLifecycle";

export type PrototypeTab = "overview" | "transactions" | "jars" | "budgets" | "reports" | "assistant" | "account";

type AuthPhase = "checking" | "authenticated" | "unauthenticated";

type AuthState = {
  phase: AuthPhase;
  errorMessage: string;
  user: UserProfile | null;
  home: HomeOutput | null;
};

export function FinancePrototypePage() {
  const [auth, setAuth] = useState<AuthState>({
    phase: "checking",
    errorMessage: "",
    user: null,
    home: null,
  });
  const location = useLocation();
  const navigate = useNavigate();
  const tab = tabFromPath(location.pathname);
  const walletDetailID = walletDetailIDFromPath(location.pathname);
  const assistantSearch = new URLSearchParams(location.searchStr);
  const assistantHandoff = tab === "assistant"
    ? parseAssistantHandoff({ month: assistantSearch.get("month") ?? undefined, jar_id: assistantSearch.get("jar_id") ?? undefined })
    : null;
  const [masked, setMasked] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [aiEntryOpen, setAiEntryOpen] = useState(false);
  const [transactionRefresh, setTransactionRefresh] = useState(0);
  const [feedbackRefresh, setFeedbackRefresh] = useState(0);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [queueSnapshot, setQueueSnapshot] = useState(() => emptyQuickAddQueueSnapshot());
  const [queueRows, setQueueRows] = useState<{ ownerId: string; rows: OfflineOutboxRow[] }>({ ownerId: "", rows: [] });
  const queueLifecycleRef = useRef<QuickAddQueueLifecycle | null>(null);

  useEffect(() => {
    let cancelled = false;
    const handleAuth = async (): Promise<void> => {
      const url = new URL(window.location.href);
      const query = new URLSearchParams(url.search);
      const statePath = url.pathname;

      try {
        if (statePath === "/auth/google") {
          window.location.replace(API_ROUTES.START_GOOGLE_AUTH);
          return;
        }
        if (isAuthCallbackPath(statePath)) {
          const directLogin = extractFixtureLoginFromQueryParams(query);
          if (directLogin) {
            await acceptLogin(directLogin);
          } else if (query.get("code")) {
            const loginOutput = await loginWithGoogleCode(query.get("code") ?? "");
            await acceptLogin(loginOutput);
          } else if (query.get("subject") && query.get("email")) {
            const loginOutput = await loginWithGoogleFixture(query);
            await acceptLogin(loginOutput);
          } else if (query.get("error")) {
            setAuth((prev) => ({ ...prev, phase: "unauthenticated", errorMessage: query.get("error") ?? "Đăng nhập Google bị hủy" }));
          } else {
            setAuth((prev) => ({ ...prev, phase: "unauthenticated", errorMessage: "Không nhận được thông tin xác thực từ Google" }));
          }
          void navigate({ to: "/", search: {}, replace: true });
          return;
        }

        const token = getStoredToken();
        if (!token) {
          setAuth({ phase: "unauthenticated", errorMessage: "", user: null, home: null });
          return;
        }
        const storedSession = readSession();
        try {
          const rawProfile = await fetchProfile(token);
          let home: HomeOutput | null = null;
          try {
            home = await fetchHome(token);
          } catch (error) {
            // A cold offline bootstrap may keep the stored profile, but only
            // for a transport failure. An auth/HTTP rejection must fall through
            // to the hard session clear below.
            if (!isNetworkFailure(error)) throw error;
          }
          const profile = await initializeAccountTimezone(rawProfile, token);
          if (readSession()?.user.id !== storedSession?.user.id) return;
          if (!cancelled) {
            setAuth({ phase: "authenticated", errorMessage: "", user: profile, home });
          }
        } catch (error) {
          if (readSession()?.token !== token) return;
          if (
            isNetworkFailure(error) &&
            storedSession &&
            storedSession.token === token &&
            storedSession.user?.id &&
            storedSessionIsUnexpired(storedSession)
          ) {
            // The browser profile is the only source available offline. The
            // expiry check keeps an old session from becoming a local identity.
            if (!cancelled) {
              setAuth({ phase: "authenticated", errorMessage: "", user: storedSession.user, home: null });
            }
            return;
          }
          if (storedSession?.user?.id) {
            await holdQuickAddOwnerAtAuthBoundary(storedSession.user.id).catch(() => undefined);
          }
          clearSession();
          if (!cancelled) {
            setAuth({
              phase: "unauthenticated",
              errorMessage: error instanceof Error ? error.message : "Không thể lấy thông tin tài khoản",
              user: null,
              home: null,
            });
          }
        }
      } catch (error) {
        const previousOwnerID = readSession()?.user.id ?? "";
        if (previousOwnerID) {
          await holdQuickAddOwnerAtAuthBoundary(previousOwnerID).catch(() => undefined);
        }
        clearSession();
        if (!cancelled) {
          setAuth({
            phase: "unauthenticated",
            errorMessage: error instanceof Error ? error.message : "Không thể lấy thông tin tài khoản",
            user: null,
            home: null,
          });
        }
      }
    };

    void handleAuth();

    return () => {
      cancelled = true;
    };
  }, []);

  const acceptLogin = async (loginOutput: LoginOutput): Promise<void> => {
    const previousOwnerID = readSession()?.user.id ?? "";
    if (previousOwnerID && previousOwnerID !== loginOutput.user.id) {
      // An account switch without an explicit logout must still hold the old
      // owner's queue and purge that owner's Quick Add read snapshot.
      await holdQuickAddOwnerAtAuthBoundary(previousOwnerID).catch(() => undefined);
    }
    writeSession({
      token: loginOutput.token,
      user: loginOutput.user,
      expiresAt: loginOutput.expires_at,
      refreshToken: loginOutput.refresh_token,
      refreshExpiresAt: loginOutput.refresh_expires_at,
    });
    const token = loginOutput.token;
    const rawProfile = await fetchProfile(token);
    const [profile, home] = await Promise.all([initializeAccountTimezone(rawProfile, token), fetchHome(token)]);
    setAuth({
      phase: "authenticated",
      errorMessage: "",
      user: profile,
      home,
    });
  };

  const handleGoogleLogin = (): void => {
    if (isLoggingIn) return;
    setIsLoggingIn(true);
    setAuth((current) => ({ ...current, errorMessage: "" }));
    const frontendCallback = encodeURIComponent(`${window.location.origin}${APP_ROUTES.AUTH_CALLBACK_PATH}`);
    window.location.href = `${API_ROUTES.START_GOOGLE_AUTH}?frontend_callback=${frontendCallback}`;
    setIsLoggingIn(false);
  };

  const handlePasswordLogin = async (): Promise<void> => {
    if (isLoggingIn || !loginEmail.trim() || !loginPassword) return;
    setIsLoggingIn(true);
    setAuth((current) => ({ ...current, errorMessage: "" }));
    try {
      await acceptLogin(await loginWithPassword(loginEmail, loginPassword));
      setLoginPassword("");
    } catch (error) {
      setAuth((current) => ({
        ...current,
        phase: "unauthenticated",
        errorMessage: error instanceof Error ? error.message : "Không thể đăng nhập bằng email và mật khẩu",
      }));
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async (): Promise<void> => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    setQuickAddOpen(false);
    setAiEntryOpen(false);
    const ownerID = auth.user?.id ?? "";
    const lifecycle = queueLifecycleRef.current;
    queueLifecycleRef.current = null;
    if (lifecycle) void lifecycle.close().catch(() => undefined);
    if (ownerID) {
      // Hold the old owner's durable queue and purge only that owner's read
      // snapshot. The promise is intentionally not awaited by the click.
      void holdQuickAddOwnerAtAuthBoundary(ownerID).catch(() => undefined);
    }
    setQueueSnapshot(emptyQuickAddQueueSnapshot());
    let completed = false;
    try {
      // Owner-scoped data is purged immediately; the stored session is only
      // removed after the bounded device revocation (offline logout still
      // completes at the bound). Auth state clears after that wait so no
      // revocation is abandoned by a fast transition.
      completed = await logoutSession();
    } catch {
      // Logout must never be blocked by revocation bookkeeping.
      clearSession();
    } finally {
      const replacement = readSession();
      setAuth(!completed && replacement
        ? { phase: "authenticated", errorMessage: "", user: replacement.user, home: null }
        : { phase: "unauthenticated", errorMessage: "", user: null, home: null });
      setIsLoggingOut(false);
    }
  };

  useEffect(() => {
    if (auth.phase !== "authenticated" || !auth.user?.id) return;
    const ownerID = auth.user.id;
    let cancelled = false;
    let opened: QuickAddQueueLifecycle | null = null;
    setQueueSnapshot(emptyQuickAddQueueSnapshot(ownerID));
    void (async () => {
      try {
        opened = await openQuickAddQueueLifecycle({
          ownerId: ownerID,
          onSnapshot: (snapshot) => {
            if (!cancelled && readSession()?.user.id === ownerID) setQueueSnapshot(snapshot);
          },
          onVerified: (applied) => {
            // Verified receipts are the only trigger that refreshes ledger
            // data. Queued/conflict/rejected rows never do.
            if (applied > 0 && !cancelled && readSession()?.user.id === ownerID) {
              setTransactionRefresh((value) => value + 1);
            }
          },
        });
      } catch {
        if (!cancelled && readSession()?.user.id === ownerID) {
          setQueueSnapshot({ ...emptyQuickAddQueueSnapshot(ownerID), storageFailed: true });
        }
        return;
      }
      if (cancelled) {
        void opened.close().catch(() => undefined);
        return;
      }
      queueLifecycleRef.current = opened;
      void opened.start().catch(() => {
        if (!cancelled && readSession()?.user.id === ownerID) {
          setQueueSnapshot({ ...emptyQuickAddQueueSnapshot(ownerID), storageFailed: true });
        }
      });
    })();
    return () => {
      cancelled = true;
      const current = queueLifecycleRef.current;
      queueLifecycleRef.current = null;
      if (current) void current.close().catch(() => undefined);
      else if (opened) void opened.close().catch(() => undefined);
    };
  }, [auth.phase, auth.user?.id]);

  useEffect(() => {
    const ownerId = auth.phase === "authenticated" ? auth.user?.id ?? "" : "";
    const sessionInstanceID = readSession()?.sessionInstanceID;
    let cancelled = false;
    setQueueRows({ ownerId: "", rows: [] });
    if (!ownerId || queueSnapshot.ownerId !== ownerId) return () => { cancelled = true; };
    void (async () => {
      let outbox: Awaited<ReturnType<typeof openOfflineOutbox>> | null = null;
      try {
        outbox = await openOfflineOutbox({ ownerId });
        const rows = await outbox.list();
        const current = readSession();
        if (!cancelled && current?.user.id === ownerId && current.sessionInstanceID === sessionInstanceID) {
          setQueueRows({ ownerId, rows });
        }
      } catch {
        // The queue card's aggregate snapshot reports storage errors.
      } finally {
        await outbox?.close().catch(() => undefined);
      }
    })();
    return () => { cancelled = true; };
  }, [auth.phase, auth.user?.id, queueSnapshot]);

  const discardTerminalMutation = async (rowId: string): Promise<void> => {
    const ownerId = auth.phase === "authenticated" ? auth.user?.id ?? "" : "";
    const sessionInstanceID = readSession()?.sessionInstanceID;
    const target = queueRows.ownerId === ownerId ? queueRows.rows.find(row => row.rowId === rowId) : undefined;
    const message = target?.operation === "transaction.create"
      ? "Bỏ yêu cầu tạo bị lỗi và các yêu cầu sửa/xóa đang phụ thuộc? Giao dịch trên máy chủ sẽ không thay đổi."
      : "Bỏ yêu cầu này khỏi hàng đợi? Giao dịch trên máy chủ sẽ không thay đổi.";
    if (!ownerId || !target || !window.confirm(message)) return;
    const current = readSession();
    if (current?.user.id !== ownerId || current.sessionInstanceID !== sessionInstanceID) return;
    let outbox: Awaited<ReturnType<typeof openOfflineOutbox>> | null = null;
    try {
      outbox = await openOfflineOutbox({ ownerId });
      const latest = readSession();
      if (latest?.user.id !== ownerId || latest.sessionInstanceID !== sessionInstanceID) return;
      await outbox.cancelTerminal(rowId);
      if (readSession()?.sessionInstanceID === sessionInstanceID) void queueLifecycleRef.current?.refresh();
    } catch {
      // A stale or already handled row remains untouched; refresh its status.
      if (readSession()?.sessionInstanceID === sessionInstanceID) void queueLifecycleRef.current?.refresh();
    } finally {
      await outbox?.close().catch(() => undefined);
    }
  };

  const cancelUnsentCreate = async (rowId: string): Promise<void> => {
    const ownerId = auth.phase === "authenticated" ? auth.user?.id ?? "" : "";
    const sessionInstanceID = readSession()?.sessionInstanceID;
    if (!ownerId || !window.confirm("Bỏ giao dịch chưa gửi? Yêu cầu này sẽ không được gửi lên máy chủ.")) return;
    let outbox: Awaited<ReturnType<typeof openOfflineOutbox>> | null = null;
    try {
      outbox = await openOfflineOutbox({ ownerId });
      const current = readSession();
      if (current?.user.id !== ownerId || current.sessionInstanceID !== sessionInstanceID) return;
      await outbox.cancelUnsentCreate(rowId);
      if (readSession()?.sessionInstanceID === sessionInstanceID) void queueLifecycleRef.current?.refresh();
    } catch {
      // If a send raced the click, the atomic outbox guard leaves the intent
      // untouched; refresh to show its current state.
      if (readSession()?.sessionInstanceID === sessionInstanceID) void queueLifecycleRef.current?.refresh();
    } finally {
      await outbox?.close().catch(() => undefined);
    }
  };

  const queueDeleteAfterCreate = async (rowId: string): Promise<void> => {
    const ownerId = auth.phase === "authenticated" ? auth.user?.id ?? "" : "";
    const sessionInstanceID = readSession()?.sessionInstanceID;
    if (!ownerId || !window.confirm("Yêu cầu xóa giao dịch sau khi lần tạo được máy chủ xác nhận? Nếu lần tạo chưa rõ kết quả, yêu cầu xóa sẽ chờ và không gửi trước.")) return;
    let outbox: Awaited<ReturnType<typeof openOfflineOutbox>> | null = null;
    try {
      outbox = await openOfflineOutbox({ ownerId });
      const current = readSession();
      if (current?.user.id !== ownerId || current.sessionInstanceID !== sessionInstanceID) return;
      const parent = (await outbox.list()).find(row => row.rowId === rowId);
      const clientId = parent?.body.id;
      if (!parent || parent.operation !== "transaction.create" || parent.attemptCount === 0 ||
        (parent.state !== "pending" && parent.state !== "sending" && parent.state !== "retryWait" && parent.state !== "blockedAuth") ||
        !isCanonicalLowercaseUuid(clientId)) return;
      if (readSession()?.sessionInstanceID !== sessionInstanceID) return;
      // The placeholder is local only: the first claim atomically replaces it
      // with the verified create receipt version before any DELETE request.
      await outbox.enqueue({ operation: "transaction.delete", idempotencyKey: crypto.randomUUID(), targetId: clientId, body: { expected_version: 1 } });
      if (readSession()?.sessionInstanceID === sessionInstanceID) void queueLifecycleRef.current?.refresh();
    } catch {
      // A concurrent send, owner change, or existing child keeps the outbox
      // authoritative; refresh the card instead of claiming a deletion.
      if (readSession()?.sessionInstanceID === sessionInstanceID) void queueLifecycleRef.current?.refresh();
    } finally {
      await outbox?.close().catch(() => undefined);
    }
  };

  if (isLoggingOut || auth.phase === "checking") {
    return <AuthLoadingScreen />;
  }

  if (auth.phase === "unauthenticated") {
    return <AuthGateScreen
      email={loginEmail}
      password={loginPassword}
      isLoading={isLoggingIn}
      errorMessage={auth.errorMessage}
      onEmailChange={setLoginEmail}
      onPasswordChange={setLoginPassword}
      onPasswordLogin={handlePasswordLogin}
      onGoogleLogin={handleGoogleLogin}
    />;
  }

  const userName = auth.user?.name || "Người dùng";
  const ownerQueueRows = queueRows.ownerId === auth.user?.id ? queueRows.rows : [];

  return (
    <AccountTimezoneProvider value={resolveClientTimezone(auth.user?.timezone || DEFAULT_ACCOUNT_TIMEZONE)}>
    <>
      <MobileAppShell
        tab={tab}
        masked={masked}
        onTabChange={(nextTab) => void navigate({ to: pathFromTab(nextTab) })}
        onToggleMask={() => setMasked((value) => !value)}
        onAdd={() => setQuickAddOpen(true)}
        onAiAdd={() => { setQuickAddOpen(false); setAiEntryOpen(true); }}
        onFeedbackSubmitted={() => setFeedbackRefresh(value => value + 1)}
        refreshKey={transactionRefresh}
        immersive={tab === "assistant"}
        showHeader={location.pathname === "/" || location.pathname === "/account"}
      >
        {tab === "assistant" ? null : <QuickAddQueueStatus snapshot={queueSnapshot} rows={ownerQueueRows} onRetry={() => { void queueLifecycleRef.current?.retryNow(); }} onReloadServer={() => { void navigate({ to: "/transactions" }); setTransactionRefresh(value => value + 1); }} onDiscard={rowId => { void discardTerminalMutation(rowId); }} onCancelUnsentCreate={rowId => { void cancelUnsentCreate(rowId); }} onQueueDeleteAfterCreate={rowId => { void queueDeleteAfterCreate(rowId); }} />}
        {location.pathname === "/" ? <OverviewPanel masked={masked} refreshKey={transactionRefresh} /> : null}
        {location.pathname === "/jars" ? <JarManagementPanel masked={masked} refreshKey={transactionRefresh} /> : null}
        {/\/months\/[^/]+$/.test(location.pathname) ? <MonthDetailPanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} month={decodeURIComponent(location.pathname.split("/").at(-1) ?? "")} masked={masked} refreshKey={transactionRefresh} /> : null}
        {tab === "transactions" ? <TransactionsPanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} queueRows={ownerQueueRows} refreshKey={transactionRefresh} onChanged={() => setTransactionRefresh((value) => value + 1)} onQueueChanged={() => { void queueLifecycleRef.current?.refresh(); }} /> : null}
        {tab === "budgets" ? <BudgetsPanel masked={masked} refreshKey={transactionRefresh} onChanged={() => setTransactionRefresh(value=>value+1)} /> : null}
        {tab === "assistant" ? (
          <>
            <PageBackHeader title="Trợ lý tài chính" backTo="/account" backLabel="Về tài khoản" />
            <FinanceAssistantPanel ownerID={auth.user?.id ?? ""} masked={masked} handoff={assistantHandoff} />
          </>
        ) : null}
        {tab === "reports" ? (
          <>
            <PageBackHeader title="Báo cáo" backTo="/" backLabel="Về tổng quan" />
            <ReportsPanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} masked={masked} requestedMonth={reportMonthFromSearch(location.searchStr)} onMonthChange={(month) => { void navigate({ to: "/reports", search: { month } }); }} />
          </>
        ) : null}
        {tab === "account" ? (
          <>
            {accountSubrouteBackTitle(location.pathname) ? (
              <PageBackHeader title={accountSubrouteBackTitle(location.pathname)!} backTo="/account" backLabel="Về tài khoản" />
            ) : null}
            {location.pathname === "/account/budgets" ? <BudgetsPanel masked={masked} refreshKey={transactionRefresh} onChanged={() => setTransactionRefresh(value=>value+1)} /> : location.pathname === "/account/recurring" ? <RecurringPanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} refreshKey={transactionRefresh} onChanged={() => setTransactionRefresh(value => value + 1)} /> : location.pathname === "/account/travel" ? <TravelModePanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} masked={masked} refreshKey={transactionRefresh} onChanged={() => setTransactionRefresh(value => value + 1)} /> : location.pathname === "/account/portfolio" ? <PortfolioPanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} refreshKey={transactionRefresh} /> : location.pathname === "/account/obligations" ? <ObligationsPanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} refreshKey={transactionRefresh} onChanged={() => setTransactionRefresh(value => value + 1)} /> : location.pathname === "/account/credit" ? <CreditLedgerPanel ownerID={auth.user?.id ?? ""} refreshKey={transactionRefresh} onChanged={() => setTransactionRefresh(value => value + 1)} /> : location.pathname === "/account/notifications" ? <NotificationsPanel ownerID={auth.user?.id ?? ""} refreshKey={transactionRefresh} /> : location.pathname === "/account/bank-imports" ? <BankNotificationImportsPanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} refreshKey={transactionRefresh} /> : location.pathname === "/account/api-keys" ? <ApiKeysPanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} refreshKey={transactionRefresh} /> : location.pathname === "/account/settings" ? <SettingsPanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} refreshKey={transactionRefresh} /> : location.pathname === "/account/groups/new" || /\/account\/groups\/[^/]+\/edit$/.test(location.pathname) ? <GroupEditorPage /> : location.pathname.startsWith("/account/groups") ? <GroupManagementPanel /> : location.pathname === "/account/wallets" ? <WalletManagementPanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} refreshKey={transactionRefresh} onChanged={() => setTransactionRefresh((value) => value + 1)} /> : walletDetailID ? <WalletDetailRoutePanel key={auth.user?.id ?? ""} ownerID={auth.user?.id ?? ""} walletId={walletDetailID} refreshKey={transactionRefresh} onBack={() => { void navigate({ to: "/account/wallets" }); }} onChanged={() => setTransactionRefresh((value) => value + 1)} onQueueChanged={() => { void queueLifecycleRef.current?.refresh(); }} /> : location.pathname.startsWith("/account/feedback") ? <FeedbackPanel refreshKey={feedbackRefresh} /> : <AccountPanel user={auth.user} onLogout={() => void handleLogout()} loggingOut={isLoggingOut} onTimezoneChange={user => setAuth(current => ({ ...current, user }))} />}
          </>
        ) : null}
      </MobileAppShell>
      {quickAddOpen ? <QuickAddSheet onClose={() => { setQuickAddOpen(false); void queueLifecycleRef.current?.refresh(); }} onQueueChanged={() => { void queueLifecycleRef.current?.refresh(); }} onAiEntry={() => { setQuickAddOpen(false); setAiEntryOpen(true); }} onSaved={() => { setTransactionRefresh((value) => value + 1); void queueLifecycleRef.current?.refresh(); }} /> : null}
      {aiEntryOpen ? <AiEntrySheet onClose={() => setAiEntryOpen(false)} onSaved={() => setTransactionRefresh(value => value + 1)} /> : null}
    </>
    </AccountTimezoneProvider>
  );
}

function accountSubrouteBackTitle(pathname: string): string | null {
  switch (pathname) {
    case "/account/budgets": return "Ngân sách";
    case "/account/recurring": return "Giao dịch định kỳ";
    case "/account/travel": return "Chế độ du lịch";
    case "/account/portfolio": return "Tài sản tích lũy";
    case "/account/obligations": return "Sổ nợ";
    case "/account/credit": return "Sổ tín dụng";
    case "/account/notifications": return "Thông báo";
    case "/account/bank-imports": return "Thông báo ngân hàng";
    case "/account/api-keys": return "API Keys";
    case "/account/settings": return "Cài đặt";
    default: return pathname.startsWith("/account/feedback") ? "Phản hồi" : null;
  }
}

function tabFromPath(pathname: string): PrototypeTab {
  if (pathname.startsWith("/transactions")) return "transactions";
  if (pathname.startsWith("/jars")) return "jars";
  if (pathname.startsWith("/budgets")) return "budgets";
  if (pathname.startsWith("/reports")) return "reports";
  if (pathname.startsWith("/assistant")) return "assistant";
  if (pathname.startsWith("/account")) return "account";
  return "overview";
}

function pathFromTab(tab: PrototypeTab): "/" | "/transactions" | "/jars" | "/budgets" | "/reports" | "/assistant" | "/account" {
  const paths: Record<PrototypeTab, "/" | "/transactions" | "/jars" | "/budgets" | "/reports" | "/assistant" | "/account"> = {
	 overview: "/",
	 transactions: "/transactions",
	 jars: "/jars",
	 budgets: "/budgets",
	 reports: "/reports",
	 assistant: "/assistant",
    account: "/account",
  };
  return paths[tab];
}

function isNetworkFailure(error: unknown): boolean {
  return error instanceof ApiError && error.code === "NETWORK" && error.status === 0;
}

function storedSessionIsUnexpired(session: AuthSession): boolean {
  const expiresAt = Date.parse(session.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt > Date.now();
}

function AuthLoadingScreen() {
  return (
    <main className="min-h-screen bg-canvas text-ink">
      <div className="mx-auto flex min-h-screen max-w-[430px] items-center justify-center bg-canvas px-4">
        <Text>Đang kiểm tra phiên đăng nhập...</Text>
      </div>
    </main>
  );
}

function AuthGateScreen({
  email,
  password,
  isLoading,
  errorMessage,
  onEmailChange,
  onPasswordChange,
  onPasswordLogin,
  onGoogleLogin,
}: {
  email: string;
  password: string;
  isLoading: boolean;
  errorMessage: string;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onPasswordLogin: () => void;
  onGoogleLogin: () => void;
}) {
  return (
    <main className="min-h-screen bg-canvas text-ink">
      <div className="mx-auto flex min-h-screen max-w-[430px] flex-col items-center justify-center gap-4 px-6">
        <div className="grid h-16 w-16 place-items-center rounded-full bg-action text-2xl font-bold text-card">M</div>
        <Text as="h1" size="2xl" weight="bold" className="text-center">MyPocket</Text>
        <Text size="sm" tone="secondary" className="text-center">Đăng nhập bằng email và mật khẩu để tiếp tục.</Text>
        {errorMessage ? <StatusMessage tone="danger">{errorMessage}</StatusMessage> : null}
        <form className="mt-2 flex w-full flex-col gap-3" onSubmit={(event) => { event.preventDefault(); onPasswordLogin(); }}>
          <FormField label="Email">
            <BaseTextInput
              aria-label="Email"
              autoComplete="username"
              inputMode="email"
              required
              value={email}
              onChange={(event) => onEmailChange(event.target.value)}
              placeholder="you@example.com"
            />
          </FormField>
          <FormField label="Mật khẩu">
            <BaseTextInput
              aria-label="Mật khẩu"
              autoComplete="current-password"
              required
              type="password"
              value={password}
              onChange={(event) => onPasswordChange(event.target.value)}
              placeholder="Nhập mật khẩu"
            />
          </FormField>
          <BaseButton variant="primary" size="md" type="submit" disabled={isLoading} loading={isLoading}>
            Đăng nhập
          </BaseButton>
        </form>
        <div className="flex w-full items-center gap-3 py-1" aria-hidden="true">
          <span className="h-px flex-1 bg-line" />
          <Text size="xs" tone="muted">hoặc</Text>
          <span className="h-px flex-1 bg-line" />
        </div>
        <BaseButton variant="secondary" size="md" type="button" onClick={onGoogleLogin} disabled={isLoading}>
          Đăng nhập bằng Google
        </BaseButton>
      </div>
    </main>
  );
}
