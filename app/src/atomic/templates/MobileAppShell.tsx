import type { ReactNode } from "react";
import { useRef } from "react";
import { AppHeader } from "../organisms/AppHeader";
import { BottomNavigation } from "../organisms/BottomNavigation";
import type { PrototypeTab } from "../pages/FinancePrototypePage";
import { FeedbackFloatingBubble } from "../organisms/FeedbackFloatingBubble";
import { PwaInstallPrompt } from "../organisms/PwaInstallPrompt";

export function MobileAppShell({
  tab,
  masked,
  children,
  onTabChange,
  onToggleMask,
  onAdd,
  onAiAdd,
  refreshKey = 0,
  showHeader = true,
  immersive = false,
  onFeedbackSubmitted,
}: {
  tab: PrototypeTab;
  masked: boolean;
  children: ReactNode;
  onTabChange: (tab: PrototypeTab) => void;
  onToggleMask: () => void;
  onAdd: () => void;
  onAiAdd?: () => void;
  refreshKey?: number;
  showHeader?: boolean;
  immersive?: boolean;
  onFeedbackSubmitted?: () => void;
}) {
  const captureRoot = useRef<HTMLElement>(null);
  return (
    <main ref={captureRoot} className="mypocket-app-root min-h-screen bg-canvas text-ink">
      <div className={`mx-auto min-h-screen max-w-[430px] bg-canvas shadow-shell ${immersive ? "pb-0" : "pb-28"}`}>
        {showHeader && !immersive ? <AppHeader masked={masked} onToggleMask={onToggleMask} refreshKey={refreshKey} /> : null}
        <section className={`space-y-3 px-4 ${showHeader || immersive ? "" : "pt-3"}`}>{children}</section>
        {immersive ? null : <BottomNavigation tab={tab} onTabChange={onTabChange} onAdd={onAdd} onAiAdd={onAiAdd} />}
        {immersive ? null : <FeedbackFloatingBubble captureRoot={captureRoot} onSubmitted={onFeedbackSubmitted} />}
        {immersive ? null : <PwaInstallPrompt />}
      </div>
    </main>
  );
}
