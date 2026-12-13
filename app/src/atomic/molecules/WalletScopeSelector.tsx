import { ChevronDown, CreditCard, Globe, PiggyBank, WalletCards } from "lucide-react";
import { useState } from "react";
import { BaseButton } from "../atoms/BaseButton";
import { IconBadge } from "../atoms/IconBadge";
import { Text } from "../atoms/Text";
import { BaseBottomSheet } from "./BaseBottomSheet";
import { WalletSelectionList } from "./WalletSelectionList";
import type { Wallet } from "../../services/wallets";

function walletIcon(wallet?: Wallet) {
  if (!wallet) return Globe;
  if (wallet.type === "credit") return CreditCard;
  if (wallet.type === "goal") return PiggyBank;
  return WalletCards;
}

export function WalletScopeSelector({ wallets, selectedID, onSelect, onAdd, onEdit }: {
  wallets: Wallet[];
  selectedID: string | null;
  onSelect: (id: string | null) => void;
  onAdd?: () => void;
  onEdit?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = wallets.find(wallet => wallet.id === selectedID);
  const choose = (id: string | null) => {
    setOpen(false);
    onSelect(id);
  };
  return <>
    <BaseButton
      variant="chip"
      size="md"
      className="w-full justify-between gap-2 px-3"
      aria-label="Chọn ví giao dịch"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => setOpen(true)}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <IconBadge icon={walletIcon(selected)} size="sm" shape="circle" tone={selected?.type === "goal" ? "success" : selected?.type === "credit" ? "categoryTeal" : "categorySlate"} />
        <Text as="span" size="sm" weight="semibold" className="truncate">{selected?.name ?? "Tổng cộng"}</Text>
      </span>
      <ChevronDown size={18} aria-hidden="true" className="shrink-0 text-secondary" />
    </BaseButton>
    {open ? <BaseBottomSheet
      presentation="form"
      title="Chọn Ví"
      closeLabel="Đóng"
      onClose={() => setOpen(false)}
      headerAction={onEdit ? <BaseButton variant="chip" size="sm" onClick={onEdit}>Sửa</BaseButton> : undefined}
    >
      <WalletSelectionList
        wallets={wallets}
        selectedID={selectedID}
        editing={false}
        onSelect={choose}
        onAdd={onAdd ? () => { setOpen(false); onAdd(); } : undefined}
      />
    </BaseBottomSheet> : null}
  </>;
}
