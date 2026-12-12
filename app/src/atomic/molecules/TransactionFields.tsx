import { useEffect, useState } from "react";
import { AlignLeft, Tags, WalletCards } from "lucide-react";
import { BaseButton } from "../atoms/BaseButton";
import { BaseSelect, BaseTextInput, FormField } from "../atoms/FormField";
import { BaseSwitch } from "../atoms/BaseSwitch";
import { BaseModal } from "../atoms/BaseModal";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Divider } from "../atoms/Divider";
import { SegmentedControl } from "../atoms/SegmentedControl";
import { FormSelectorRow } from "./FormSelectorRow";
import { DateField } from "./DateField";
import { AmountField } from "./AmountField";
import { CategoryTreeSelector } from "./CategoryTreeSelector";
import { Text } from "../atoms/Text";
import { categoryPresentationFor } from "../atoms/categoryPresentation";
import { categoryAppliesToTransaction } from "../../services/transactionLogic";
import type { Category } from "../../services/categories";
import type { Wallet } from "../../services/wallets";
import { defaultTransactionReminderLocal, type TransactionType } from "../../services/transactions";
import type { TravelEvent } from "../../services/travel";
import { Users, MapPin, Bell } from "lucide-react";
import { localDateTimeAt } from "../../services/accountTime";

export type TransactionDetailSection = {
  /** True only while a fresh capability read proved `transaction_details_v1`. */
  editable: boolean;
  /** True only while fresh `transaction_reminders_v1` + operational push + active subscription are proved. */
  reminderEditable?: boolean;
  /** True when server push is operational and browser supports Web Push, awaiting click registration. */
  canRegisterReminder?: boolean;
  /** True while browser push registration is in flight. */
  registeringReminder?: boolean;
  /** Optional guidance when reminder delivery needs permission/registration or failed. */
  reminderNotice?: string | null;
  /** Click-triggered browser push registration (never called automatically on mount). */
  onRegisterReminder?: () => void;
  /** Native-set or saved reminder on an existing row; shown read-only when `reminderEditable` is false. */
  remindAt?: string | null;
  /** Owner timezone for rendering the reminder fact and defaulting new reminders. */
  timezone: string;
  /** Why the fields are read-only; shown only when not editable. */
  gatedNotice?: string | null;
};

/** "HH:mm DD/MM/YYYY" for the read-only reminder fact, in the owner timezone. */
function reminderFactAt(remindAt: string, timezone: string): string {
  const [date, time] = localDateTimeAt(remindAt, timezone).split("T");
  if (!date || !time) return "";
  const [year, month, day] = date.split("-");
  return `${time} ${day}/${month}/${year}`;
}
export type TransactionFormState = { type: TransactionType; amount: string; walletID: string; categoryID: string; jarID?: string; occurredAt: string; note: string; includedInReports: boolean; travelEventID?: string; people?: string; location?: string; remindAt?: string };
export type TransactionJarOption = { jar_id: string; name: string; active: boolean };
export type TransactionTravelField = { events: TravelEvent[]; value: string; onChange: (travelEventID: string) => void; hint?: string };
export function TransactionFields({ state, onChange, wallets, categories, jars = [], travel, details: detailSection, disabled = false }: { state: TransactionFormState; onChange: (next: TransactionFormState) => void; wallets: Wallet[]; categories: Category[]; jars?: TransactionJarOption[]; travel?: TransactionTravelField; details?: TransactionDetailSection; disabled?: boolean }) {
  const [picker, setPicker] = useState<"wallet" | "category" | null>(null), [detailsOpen, setDetails] = useState(() => {
    if (!detailSection) return false;
    const people = state.people?.trim() ?? "";
    const location = state.location?.trim() ?? "";
    return people !== "" || location !== "" || Boolean(detailSection.remindAt);
  });
  const wallet = wallets.find(item => item.id === state.walletID);
  const applicable = categories.filter(category => categoryAppliesToTransaction(category, state.type, state.walletID, wallet?.type));
  const selectedCategory = categories.find(item => item.id === state.categoryID);
  const display = selectedCategory ? categoryPresentationFor(selectedCategory.system_key ?? selectedCategory.icon_key) : undefined;
  useEffect(() => {
    if (!state.categoryID && applicable[0]) onChange({ ...state, categoryID: applicable[0].id });
  }, [applicable, onChange, state]);
  const change = (patch: Partial<TransactionFormState>) => {
    const next = { ...state, ...patch };
    if ("type" in patch || "walletID" in patch) {
      const c = categories.find(item => item.id === next.categoryID);
      if (c && !categoryAppliesToTransaction(c, next.type, next.walletID, wallets.find(item => item.id === next.walletID)?.type)) next.categoryID = "";
    }
    if (next.type === "income" || categories.find(item => item.id === next.categoryID)?.system_key === "expense_transfer_out") next.jarID = "";
    onChange(next);
  };
  return <div className="space-y-3">
    <SurfaceCard tone="form" padding="md">
      <SegmentedControl disabled={disabled} value={state.type} options={[{ value: "expense", label: "Khoản chi" }, { value: "income", label: "Khoản thu" }]} onChange={type => change({ type })} />
      <div className="mt-3"><FormSelectorRow label="Ví" value={wallet?.name ?? "Chọn ví"} placeholder={!wallet} icon={WalletCards} disabled={disabled} onClick={() => setPicker("wallet")} /></div>
      <Divider />
      <AmountField value={state.amount} disabled={disabled} onChange={amount => change({ amount })} />
      <Divider />
      <FormSelectorRow label="Nhóm" value={selectedCategory?.name ?? "Chọn nhóm"} placeholder={!selectedCategory} icon={display?.icon ?? Tags} tone={display?.tone ?? "neutral"} disabled={disabled} onClick={() => setPicker("category")} />
      <Divider />
      {travel ? <><FormField label="Chuyến đi"><BaseSelect aria-label="Chọn chuyến đi" disabled={disabled} value={travel.value} onChange={event => travel.onChange(event.target.value)}><option value="">Không gắn chuyến</option>{travel.events.map(event => <option key={event.id} value={event.id}>{event.name}</option>)}</BaseSelect>{travel.hint ? <Text as="p" size="xs" tone="secondary">{travel.hint}</Text> : null}</FormField><Divider /></> : null}
      {state.type === "expense" && selectedCategory?.system_key !== "expense_transfer_out" && jars.length > 0 ? <><FormField label="Hũ (tùy chọn)"><BaseSelect aria-label="Chọn hũ cho giao dịch" disabled={disabled} value={state.jarID ?? ""} onChange={event => change({ jarID: event.target.value })}><option value="">Không gắn hũ</option>{jars.map(jar => <option key={jar.jar_id} value={jar.jar_id}>{jar.active ? jar.name : `${jar.name} (đã gỡ khỏi tháng)`}</option>)}</BaseSelect></FormField><Divider /></> : null}
      <div className="flex items-center gap-4 py-3"><AlignLeft size={22} aria-hidden className="shrink-0" /><BaseTextInput aria-label="Ghi chú" placeholder="Ghi chú" variant="inline" disabled={disabled} value={state.note} onChange={e => change({ note: e.target.value })} /></div>
      <Divider />
      <DateField value={state.occurredAt} disabled={disabled} onChange={day => change({ occurredAt: day.includes("T") ? day : day + "T00:00" })} />
    </SurfaceCard>
    <SurfaceCard tone="form" padding="sm"><BaseButton variant="ghost" disabled={disabled} className="w-full" aria-expanded={detailsOpen} onClick={() => setDetails(!detailsOpen)}>{detailsOpen ? "Ẩn chi tiết" : "Thêm chi tiết"}</BaseButton>
      {detailsOpen ? <div className="space-y-3 px-2">
        {detailSection ? (detailSection.editable
          ? <>
              <FormField label="Với"><BaseTextInput aria-label="Với" placeholder="An, Bình, ..." variant="default" disabled={disabled} value={state.people ?? ""} onChange={e => change({ people: e.target.value })} /></FormField>
              <FormField label="Địa điểm"><BaseTextInput aria-label="Địa điểm" placeholder="Chợ Bến Thành" variant="default" disabled={disabled} value={state.location ?? ""} onChange={e => change({ location: e.target.value })} /></FormField>
              {detailSection.reminderEditable ? (
                <div className="space-y-2">
                  <BaseSwitch label="Nhắc nhở giao dịch" disabled={disabled} checked={Boolean(state.remindAt)} onChange={e => change({ remindAt: e.target.checked ? defaultTransactionReminderLocal(detailSection.timezone) : "" })} />
                  {state.remindAt ? (
                    <>
                      <DateField label="Ngày nhắc nhở" value={state.remindAt} disabled={disabled} onChange={day => change({ remindAt: day.includes("T") ? day : `${day}T${state.remindAt?.slice(11, 16) || "08:00"}` })} />
                      <div className="flex items-center gap-3"><Text as="span">Giờ nhắc nhở</Text><BaseTextInput type="time" aria-label="Giờ nhắc nhở" disabled={disabled} value={state.remindAt.slice(11, 16)} onChange={e => { if (e.target.value) change({ remindAt: `${state.remindAt?.slice(0, 10) || defaultTransactionReminderLocal(detailSection.timezone).slice(0, 10)}T${e.target.value}` }); }} /></div>
                      <Text as="p" size="xs" tone="secondary">Thông báo chỉ nhắc chung, không chứa số liệu. Nhắc đã gửi tới dịch vụ đẩy không thể thu hồi.</Text>
                    </>
                  ) : null}
                </div>
              ) : (
                <>
                  {detailSection.remindAt ? <div className="flex items-center gap-3"><Bell size={18} aria-hidden className="shrink-0" /><Text as="span" size="xs" tone="secondary">{`Nhắc nhở: ${reminderFactAt(detailSection.remindAt, detailSection.timezone)}`}</Text></div> : null}
                  {detailSection.canRegisterReminder && detailSection.onRegisterReminder ? (
                    <div className="space-y-2">
                      <BaseButton variant="secondary" size="sm" loading={detailSection.registeringReminder} disabled={disabled} onClick={detailSection.onRegisterReminder}>Bật nhắc trên trình duyệt này</BaseButton>
                      <Text as="p" size="xs" tone="secondary">Đăng ký trình duyệt trước khi đặt nhắc nhở giao dịch. Thông báo chỉ nhắc chung, không chứa số liệu.</Text>
                    </div>
                  ) : null}
                  {detailSection.reminderNotice ? <Text as="p" size="xs" tone="secondary">{detailSection.reminderNotice}</Text> : null}
                </>
              )}
            </>
          : <>
              {state.people ? <div className="flex items-center gap-3"><Users size={18} aria-hidden className="shrink-0" /><Text as="span" size="xs" tone="secondary">{`Với: ${state.people}`}</Text></div> : null}
              {state.location ? <div className="flex items-center gap-3"><MapPin size={18} aria-hidden className="shrink-0" /><Text as="span" size="xs" tone="secondary">{`Địa điểm: ${state.location}`}</Text></div> : null}
              {detailSection.remindAt ? <div className="flex items-center gap-3"><Bell size={18} aria-hidden className="shrink-0" /><Text as="span" size="xs" tone="secondary">{`Nhắc nhở: ${reminderFactAt(detailSection.remindAt, detailSection.timezone)}`}</Text></div> : null}
              {state.people || state.location || detailSection.remindAt ? <Text as="p" size="xs" tone="secondary">{detailSection.gatedNotice ?? "Máy chủ hiện chưa cho phép web sửa thông tin này."}</Text> : null}
            </>) : null}
        <BaseSwitch label="Tính vào báo cáo" disabled={disabled} checked={state.includedInReports} onChange={e => change({ includedInReports: e.target.checked })} /><div className="flex items-center gap-3"><Text as="span">Giờ giao dịch</Text><BaseTextInput type="time" aria-label="Giờ giao dịch" disabled={disabled || !state.occurredAt} value={state.occurredAt.slice(11, 16)} onChange={e => { if (e.target.value) change({ occurredAt: state.occurredAt.slice(0, 10) + "T" + e.target.value }); }} /></div></div> : null}
    </SurfaceCard>
    {picker ? <BaseModal label={picker === "wallet" ? "Chọn ví" : "Chọn nhóm"} onClose={() => setPicker(null)}>
      <div className="space-y-3"><Text size="lg" weight="bold">{picker === "wallet" ? "Chọn ví" : "Chọn nhóm"}</Text>
        {picker === "category" ? <CategoryTreeSelector categories={categories.filter(category => category.kind === state.type)} selectableIDs={applicable.map(category => category.id)} selectedID={state.categoryID} clearLabel="" onSelect={categoryID => { if (categoryID) change({ categoryID }); setPicker(null); }} /> : wallets.filter(item => item.type !== "credit").map(item => <FormSelectorRow key={item.id} label={item.name} value={item.name} icon={WalletCards} onClick={() => { change({ walletID: item.id }); setPicker(null); }} />)}
        <BaseButton variant="ghost" onClick={() => setPicker(null)}>Hủy</BaseButton>
      </div>
    </BaseModal> : null}
  </div>;
}
