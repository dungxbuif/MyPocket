import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { BaseButton } from "../atoms/BaseButton";
import { Divider } from "../atoms/Divider";
import { BaseSelect, FormField } from "../atoms/FormField";
import { StatusMessage } from "../atoms/StatusMessage";
import { Text } from "../atoms/Text";
import { getStoredToken, updateAccountTimezone, type UserProfile } from "../../services/auth";
import { ProfileHeroCard } from "../molecules/ProfileHeroCard";
import { Wallet, Layers3, MessageCircle, MessageSquareText, PieChart, BarChart3, Repeat2, Plane, ChartNoAxesCombined, HandCoins, CreditCard, Bell, Landmark, KeyRound, Settings, CalendarDays } from "lucide-react";
import { AccountMenuRow } from "../molecules/AccountMenuRow";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { accountMonthKey } from "../../services/accountTime";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";

export function AccountPanel({
  user,
  onLogout,
  loggingOut = false,
  onTimezoneChange,
}: {
  user: UserProfile | null;
  onLogout: () => void;
  loggingOut?: boolean;
  onTimezoneChange: (user: UserProfile) => void;
}) {
  const navigate = useNavigate();
  const timezone = useAccountTimezone();
  const [timezoneValue, setTimezoneValue] = useState(user?.timezone ?? "Asia/Ho_Chi_Minh");
  const [savingTimezone, setSavingTimezone] = useState(false);
  const [timezoneMessage, setTimezoneMessage] = useState("");
  const [timezoneError, setTimezoneError] = useState("");
  const timezones = useMemo(() => {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] };
    const supported = intl.supportedValuesOf?.("timeZone") ?? ["Asia/Ho_Chi_Minh", "America/Los_Angeles", "Europe/London", "UTC"];
    return [...new Set(["UTC", ...(user?.timezone ? [user.timezone] : []), ...supported])].sort((a, b) => a.localeCompare(b));
  }, [user?.timezone]);

  useEffect(() => {
    setTimezoneValue(user?.timezone ?? "Asia/Ho_Chi_Minh");
  }, [user?.timezone]);

  const saveTimezone = async () => {
    if (!user || savingTimezone || timezoneValue === user.timezone) return;
    setSavingTimezone(true);
    setTimezoneMessage("");
    setTimezoneError("");
    try {
      const updated = await updateAccountTimezone(timezoneValue, false, getStoredToken());
      onTimezoneChange(updated);
      setTimezoneMessage("Đã cập nhật múi giờ tài khoản.");
    } catch (error) {
      setTimezoneError(error instanceof Error ? error.message : "Không thể cập nhật múi giờ.");
    } finally {
      setSavingTimezone(false);
    }
  };

  return (
    <div className="space-y-4">
      <ProfileHeroCard user={user} />

      <div className="space-y-1.5">
        <Text size="xs" weight="bold" tone="secondary" className="px-1 uppercase tracking-wide">Ví</Text>
        <SurfaceCard radius="reference" className="overflow-hidden">
          <AccountMenuRow to="/account/wallets" icon={Wallet} label="Ví của tôi" />
          <Divider className="mx-4" />
          <AccountMenuRow to="/account/groups" icon={Layers3} label="Nhóm" />
          <Divider className="mx-4" />
          <AccountMenuRow to="/account/budgets" icon={PieChart} label="Ngân sách" />
        </SurfaceCard>
      </div>

      <div className="space-y-1.5">
        <Text size="xs" weight="bold" tone="secondary" className="px-1 uppercase tracking-wide">Ghi giao dịch thông minh</Text>
        <SurfaceCard radius="reference" className="overflow-hidden">
          <AccountMenuRow to="/account/bank-imports" icon={Landmark} label="Nhập thông báo ngân hàng" />
          <Divider className="mx-4" />
          <AccountMenuRow to="/account/notifications" icon={Bell} label="Thông báo" />
        </SurfaceCard>
      </div>

      <div className="space-y-1.5">
        <Text size="xs" weight="bold" tone="secondary" className="px-1 uppercase tracking-wide">Định kì & Tiện ích</Text>
        <SurfaceCard radius="reference" className="overflow-hidden">
          <AccountMenuRow to="/account/recurring" icon={Repeat2} label="Giao dịch định kỳ" />
          <Divider className="mx-4" />
          <AccountMenuRow to="/account/obligations" icon={HandCoins} label="Sổ nợ" />
          <Divider className="mx-4" />
          <AccountMenuRow to="/account/travel" icon={Plane} label="Travel Mode" />
        </SurfaceCard>
      </div>

      <div className="space-y-1.5">
        <Text size="xs" weight="bold" tone="secondary" className="px-1 uppercase tracking-wide">Riêng của MyPocket</Text>
        <SurfaceCard radius="reference" className="overflow-hidden">
          <AccountMenuRow to="/reports" icon={BarChart3} label="Báo cáo" />
          <Divider className="mx-4" />
          <AccountMenuRow onClick={() => void navigate({ to: "/months/$month", params: { month: accountMonthKey(new Date(), timezone) } })} icon={CalendarDays} label="Tháng" />
          <Divider className="mx-4" />
          <AccountMenuRow to="/account/portfolio" icon={ChartNoAxesCombined} label="Danh mục đầu tư" />
          <Divider className="mx-4" />
          <AccountMenuRow to="/account/credit" icon={CreditCard} label="Sổ tín dụng" />
          <Divider className="mx-4" />
          <AccountMenuRow to="/assistant" icon={MessageCircle} label="Trợ lý tài chính" />
        </SurfaceCard>
      </div>

      <div className="space-y-1.5">
        <Text size="xs" weight="bold" tone="secondary" className="px-1 uppercase tracking-wide">Hỗ trợ & Cài đặt</Text>
        <SurfaceCard radius="reference" className="overflow-hidden">
          <AccountMenuRow to="/account/settings" icon={Settings} label="Cài đặt" />
          <Divider className="mx-4" />
          <AccountMenuRow to="/account/api-keys" icon={KeyRound} label="API Keys" />
          <Divider className="mx-4" />
          <AccountMenuRow to="/account/feedback" icon={MessageSquareText} label="Phản hồi" />
        </SurfaceCard>
      </div>

      <SurfaceCard padding="md" className="space-y-3">
        <Text weight="semibold">Múi giờ</Text>
        <Text size="sm" tone="secondary">Ngày và tháng trong báo cáo dùng múi giờ này. Đổi múi giờ không thay đổi thời điểm giao dịch đã lưu.</Text>
        <FormField label="Múi giờ tài khoản">
          <BaseSelect value={timezoneValue} disabled={savingTimezone} onChange={event => { setTimezoneValue(event.target.value); setTimezoneMessage(""); setTimezoneError(""); }}>
            {timezones.map(value => <option key={value} value={value}>{value}</option>)}
          </BaseSelect>
        </FormField>
        {timezoneError ? <StatusMessage tone="danger">{timezoneError}</StatusMessage> : null}
        {timezoneMessage ? <StatusMessage>{timezoneMessage}</StatusMessage> : null}
        <BaseButton className="w-full" disabled={savingTimezone || timezoneValue === user?.timezone} loading={savingTimezone} onClick={() => void saveTimezone()}>Lưu múi giờ</BaseButton>
      </SurfaceCard>

      <BaseButton variant="danger" size="md" type="button" onClick={onLogout} loading={loggingOut} loadingLabel="Đang đăng xuất…" className="w-full">Đăng xuất</BaseButton>
    </div>
  );
}
