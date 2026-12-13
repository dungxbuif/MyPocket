import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { BaseButton } from "../atoms/BaseButton";
import { BaseModal } from "../atoms/BaseModal";
import { BaseSwitch } from "../atoms/BaseSwitch";
import { BaseSelect, BaseTextArea, BaseTextInput, FormField } from "../atoms/FormField";
import { SectionTitle } from "../atoms/SectionTitle";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { AmountField } from "../molecules/AmountField";
import { BaseBottomSheet } from "../molecules/BaseBottomSheet";
import { formatVND } from "../utils/format";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { dateKeyAt, instantFromLocalDateTime, todayDateKey } from "../../services/accountTime";
import { ApiError } from "../../services/api";
import { fetchCategories, type Category } from "../../services/categories";
import { categoryAppliesToTransaction } from "../../services/transactionLogic";
import { fetchWallets, type Wallet } from "../../services/wallets";
import { commitPortfolioTradeCorrection, createPortfolioAsset, createPortfolioTrade, deletePortfolioAsset, fetchPortfolioCatalogConfig, fetchPortfolioSummary, fetchPortfolioTrades, previewPortfolioTradeCorrection, updatePortfolioAsset, updatePortfolioAssetUnit, updatePortfolioPrice, updatePortfolioPriceSource, type PortfolioAsset, type PortfolioAssetCreateInput, type PortfolioCatalogConfig, type PortfolioCatalogUnit, type PortfolioMarketProduct, type PortfolioPriceSourceUpdate, type PortfolioSummary, type PortfolioTrade, type PortfolioTradeCorrectionInput, type PortfolioTradeCorrectionResult, type PortfolioTradeInput, type PortfolioTradeSettlementInput } from "../../services/portfolio";

const today = new Date().toISOString().slice(0, 10);

function formatTradeDate(value: string, timezone: string) {
  const dateKey = dateKeyAt(value, timezone);
  if (!dateKey) return value;
  const [year, month, day] = dateKey.split("-");
  return `${day}/${month}/${year}`;
}

type CorrectionOperation = "replace" | "void";

type CorrectionDraft = {
  assetID: string;
  sourceTrade: PortfolioTrade;
  operation: CorrectionOperation;
  side: "buy" | "sell";
  quantity: string;
  unitPrice: string;
  fee: string;
  occurredOn: string;
  note: string;
  reason: string;
};

type CorrectionReview = {
  assetID: string;
  body: PortfolioTradeCorrectionInput;
  result: PortfolioTradeCorrectionResult;
};

type FrozenCorrection = {
  assetID: string;
  body: PortfolioTradeCorrectionInput;
  key: string;
};

type AssetMetadataDraft = {
  assetID: string;
  symbol: string;
  name: string;
};

type UnitSourceMode = "manual" | "automatic";

type UnitSourceDraft = {
  assetID: string;
  unit: string;
  mode: UnitSourceMode;
  productID: string;
};

const utf8Encoder = new TextEncoder();

/** The Go repository trims and then applies `len(string)`, which counts UTF-8 bytes. */
function utf8ByteLength(value: string) {
  return utf8Encoder.encode(value).length;
}

/**
 * Mirrors the native `PortfolioAssetDraftValidator` plus the server's limits.
 * The Go repository trims and then applies `len()`, counting UTF-8 bytes, not
 * JavaScript string length; a Vietnamese name can otherwise pass here and be
 * rejected server-side. The API trims and re-validates, so an invalid draft is
 * rejected here first and never turns into a request.
 */
function validateAssetMetadata(symbol: string, name: string): { symbol: string; name: string } | string {
  const nextSymbol = symbol.trim();
  const nextName = name.trim();
  if (!nextSymbol || !nextName) return "Nhập mã và tên tài sản.";
  if (utf8ByteLength(nextSymbol) > 32) return "Mã tài sản tối đa 32 byte UTF-8 (ký tự tiếng Việt có dấu chiếm nhiều byte).";
  if (utf8ByteLength(nextName) > 160) return "Tên tài sản tối đa 160 byte UTF-8 (ký tự tiếng Việt có dấu chiếm nhiều byte).";
  return { symbol: nextSymbol, name: nextName };
}

/**
 * Catalog-first creation: the unit is part of the canonical create body and must
 * come from the backend catalog. Metadata (symbol/name) keeps the same trimmed
 * UTF-8 byte limits as the edit surface. Manual pricing needs no product id.
 */
function validateAssetCreate(symbol: string, name: string, unit: string, units: PortfolioCatalogUnit[]): PortfolioAssetCreateInput | string {
  const metadata = validateAssetMetadata(symbol, name);
  if (typeof metadata === "string") return metadata;
  const nextUnit = unit.trim();
  if (!nextUnit) return "Chọn một đơn vị từ danh mục trước khi thêm tài sản.";
  if (!units.some(entry => entry.code === nextUnit)) return "Đơn vị không có trong danh mục hiện tại. Tải lại danh mục rồi chọn lại.";
  return { symbol: metadata.symbol, name: metadata.name, unit_label: nextUnit };
}

/** A frozen create body plus the stable retry key owned by the caller. */
type FrozenAssetCreate = PortfolioAssetCreateInput & { key: string };

/** A catalog product is only offered when it matches the selected confirmed unit
 * and the exact backend valuation contract. Display names are never identity. */
function isCompatibleMarketProduct(product: PortfolioMarketProduct, unit: string) {
  const nextUnit = unit.trim();
  return !!nextUnit && product.unit === nextUnit && product.kind === "gold" && product.currency === "VND" && product.valuation_side === "buyback" && product.enabled !== false;
}

/**
 * Unit confirmation and price-source binding are two version-fenced writes, not
 * one transaction. A failure after the unit call must never claim that nothing
 * changed: the caller reloads the owner-scoped summary and keeps the editor open
 * so retry uses the version actually returned by the server.
 */
function describeUnitSourceFailure(error: unknown, phase: "unit" | "source") {
  const message = error instanceof Error ? error.message : "Không thể lưu đơn vị hoặc nguồn giá.";
  if (phase === "unit") {
    if (error instanceof ApiError && error.status === 409) {
      return `Máy chủ từ chối lần ghi đơn vị (409): ${message} Nguồn giá chưa được gửi. Danh mục đã được tải lại; hãy kiểm tra rồi thử lại với phiên bản hiện tại.`;
    }
    if (error instanceof ApiError && error.status > 0 && error.status < 500) {
      return `Máy chủ từ chối lần ghi đơn vị (${error.status}): ${message} Nguồn giá chưa được gửi. Danh mục đã được tải lại; hãy thử lại với phiên bản hiện tại.`;
    }
    return `Không có phản hồi chắc chắn cho lần ghi đơn vị, nên đơn vị CÓ THỂ đã được lưu. Nguồn giá chưa được gửi. Danh mục đã được tải lại với trạng thái thực tế; hãy kiểm tra rồi thử lại với phiên bản hiện tại. ${message}`;
  }
  const conflict = error instanceof ApiError && error.status === 409;
  return `Lần ghi đơn vị CÓ THỂ đã thành công, nhưng lần ghi nguồn giá${conflict ? " bị xung đột (409)" : " thất bại"}. Hai lần ghi không nguyên tử và trạng thái có thể đã thay đổi. Danh mục đã được tải lại với trạng thái thực tế; hãy kiểm tra đơn vị/nguồn giá hiện tại rồi thử lại với phiên bản hiện tại. ${message}`;
}

function unitSourceDraftForAsset(asset: PortfolioAsset): UnitSourceDraft {
  return {
    assetID: asset.id,
    unit: asset.unit_label?.trim() ?? "",
    mode: asset.price_mode === "automatic" ? "automatic" : "manual",
    productID: asset.market_product_id ?? "",
  };
}

/** Replace and void both review the exact JSON body that commit will send. */
function buildCorrectionBody(draft: CorrectionDraft, assetVersion: number, timezone: string): PortfolioTradeCorrectionInput | string {
  const reason = draft.reason.trim();
  if (!reason) return "Nhập lý do sửa hoặc hủy giao dịch.";
  const body: PortfolioTradeCorrectionInput = {
    source_trade_id: draft.sourceTrade.id,
    expected_asset_version: assetVersion,
    operation: draft.operation,
    reason,
  };
  if (draft.operation === "void") return body;
  const quantity = draft.quantity.trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,8})?$/.test(quantity) || Number(quantity) <= 0) return "Khối lượng phải lớn hơn 0 và có tối đa 8 chữ số thập phân.";
  const unitPrice = Number(draft.unitPrice);
  const fee = Number(draft.fee.trim() || "0");
  if (!Number.isSafeInteger(unitPrice) || unitPrice < 0) return "Giá đơn vị phải là số nguyên VND không âm.";
  if (!Number.isSafeInteger(fee) || fee < 0) return "Phí phải là số nguyên VND không âm.";
  if (!draft.occurredOn) return "Chọn ngày giao dịch.";
  // Keep the source timestamp verbatim when the reviewed date was not changed;
  // that keeps retries deterministic and does not shift the original instant.
  // A changed date means noon in the authenticated account timezone, not noon
  // in whatever timezone the browser happens to run in.
  const originalDateKey = dateKeyAt(draft.sourceTrade.occurred_at, timezone);
  let occurredAt = draft.sourceTrade.occurred_at;
  if (draft.occurredOn !== originalDateKey) {
    try {
      occurredAt = instantFromLocalDateTime(`${draft.occurredOn}T12:00:00`, timezone);
    } catch {
      return "Ngày giao dịch không hợp lệ trong múi giờ tài khoản.";
    }
  }
  const note = draft.note.trim();
  return {
    ...body,
    replacement: { side: draft.side, quantity, unit_price: unitPrice, fee, occurred_at: occurredAt, ...(note ? { note } : {}) },
  };
}

function formatSignedVND(delta: number) {
  return delta > 0 ? `+${formatVND(delta)}` : formatVND(delta);
}

function formatQuantity(value: number) {
  const rounded = Math.round(value * 1e8) / 1e8;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
}

function formatSignedQuantity(delta: number) {
  const rounded = Math.round(delta * 1e8) / 1e8;
  const text = formatQuantity(Math.abs(rounded));
  return rounded > 0 ? `+${text}` : rounded < 0 ? `-${text}` : "0";
}

function isAmbiguousMutationError(error: unknown) {
  if (!(error instanceof ApiError)) return true;
  // A lost connection, a 5xx or an unreadable success body may all mean the
  // write was committed. Only a server decision (4xx) is definitive.
  return error.code === "NETWORK" || error.code === "INVALID_RESPONSE" || error.status >= 500;
}

/** Opt-in wallet settlement selections; mirrors the native trade editor. */
type SettlementDraft = {
  walletID: string;
  principalCategoryID: string;
  feeCategoryID: string;
  principalIncludedInReports: boolean;
  feeIncludedInReports: boolean;
};

const EMPTY_SETTLEMENT: SettlementDraft = {
  walletID: "",
  principalCategoryID: "",
  feeCategoryID: "",
  principalIncludedInReports: false,
  feeIncludedInReports: false,
};

/** Frozen trade body plus the caller-owned stable retry key. */
type FrozenTradeCreate = {
  assetID: string;
  body: PortfolioTradeInput;
  json: string;
  key: string;
};

/** Settlement wallets are ordinary VND wallets; credit cards are never offered. */
function eligibleSettlementWallets(wallets: Wallet[]) {
  return wallets.filter(wallet => wallet.type !== "credit" && wallet.currency === "VND");
}

/**
 * Active categories that accept this direction in the selected wallet, using
 * the same web category policy as the ordinary transaction editor. A category
 * with no wallet restriction applies to every wallet.
 */
function settlementCategoryOptions(categories: Category[], wallet: Wallet | undefined, kind: "expense" | "income") {
  if (!wallet) return [];
  return categories.filter(category => category.kind === kind && category.is_active !== false && categoryAppliesToTransaction(category, kind, wallet.id, wallet.type));
}

/** The exact backend settlement projection; fee identity is omitted at zero fee. */
function buildTradeSettlement(settlement: SettlementDraft, walletID: string, principalCategoryID: string, feeCategoryID: string, fee: number): PortfolioTradeSettlementInput {
  return {
    wallet_id: walletID,
    principal_category_id: principalCategoryID,
    principal_included_in_reports: settlement.principalIncludedInReports,
    ...(fee > 0 ? { fee_category_id: feeCategoryID } : {}),
    fee_included_in_reports: settlement.feeIncludedInReports,
  };
}

export function PortfolioPanel({ ownerID, refreshKey = 0 }: { ownerID: string; refreshKey?: number }) {
  const timezone = useAccountTimezone();
  const [summary, setSummary] = useState<PortfolioSummary | null>(null);
  const [tradesByAsset, setTradesByAsset] = useState<Record<string, PortfolioTrade[]>>({});
  const [historyLoading, setHistoryLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [assetSheetOpen, setAssetSheetOpen] = useState(false);
  const [tradeSheetOpen, setTradeSheetOpen] = useState(false);
  const [assetForm, setAssetForm] = useState({ symbol: "", name: "", unit: "" });
  const [assetCreateError, setAssetCreateError] = useState("");
  const [assetCreateNotice, setAssetCreateNotice] = useState("");
  const frozenAssetCreateRef = useRef<FrozenAssetCreate | null>(null);
  const [tradeForm, setTradeForm] = useState({ assetID: "", side: "buy" as "buy" | "sell", quantity: "", unitPrice: "", fee: "0", occurredAt: todayDateKey(timezone) });
  const [tradeNotice, setTradeNotice] = useState("");
  const frozenTradeCreateRef = useRef<FrozenTradeCreate | null>(null);
  // Wallet settlement is opt-in. The wallet/category options are loaded lazily
  // when the owner enables it, then kept for that owner only. The epoch guard
  // prevents a late option response from painting under a newer owner.
  const [settlementEnabled, setSettlementEnabled] = useState(false);
  const [settlement, setSettlement] = useState<SettlementDraft>(EMPTY_SETTLEMENT);
  const [settlementOptions, setSettlementOptions] = useState<{ wallets: Wallet[]; categories: Category[] } | null>(null);
  const [settlementOptionsStatus, setSettlementOptionsStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [settlementOptionsError, setSettlementOptionsError] = useState("");
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  // Synchronous write lock shared by create/trade/price. `saving` only lands
  // after a React render, so two clicks in the same tick could otherwise send
  // duplicate trades. Each write owns a sequence id, so a late write from a
  // previous owner cannot clear the lock of the current owner.
  const writeSequenceRef = useRef(0);
  const activeWriteRef = useRef<number | null>(null);

  // Correction editor state. `correctionSessionRef` invalidates every pending
  // preview/commit callback when the editor closes, the draft is edited or the
  // owner changes, so a late response can never paint into a newer review.
  const [correction, setCorrection] = useState<CorrectionDraft | null>(null);
  const [correctionReview, setCorrectionReview] = useState<CorrectionReview | null>(null);
  const [correctionError, setCorrectionError] = useState("");
  const [correctionNotice, setCorrectionNotice] = useState("");
  const [correctionBusy, setCorrectionBusy] = useState(false);
  const [correctionFrozen, setCorrectionFrozen] = useState(false);
  const correctionLockRef = useRef(false);
  const correctionSessionRef = useRef(0);
  const frozenCorrectionRef = useRef<FrozenCorrection | null>(null);

  // Asset metadata edit/delete state. One session id invalidates both pending
  // mutation callbacks on close, owner change or logout so a late PATCH/DELETE
  // can never paint or clear state belonging to another owner.
  const [metadataDraft, setMetadataDraft] = useState<AssetMetadataDraft | null>(null);
  const [metadataError, setMetadataError] = useState("");
  const [metadataBusy, setMetadataBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<PortfolioAsset | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const metadataLockRef = useRef(false);
  const metadataSessionRef = useRef(0);

  // Unit/price-source editor. The catalog is backend-owned; both writes are
  // version-fenced and owned by the current session, so a late callback from a
  // previous owner can neither paint nor send the second step.
  const [catalog, setCatalog] = useState<PortfolioCatalogConfig | null>(null);
  const [catalogError, setCatalogError] = useState("");
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [unitSourceDraft, setUnitSourceDraft] = useState<UnitSourceDraft | null>(null);
  const [unitSourceError, setUnitSourceError] = useState("");
  const [unitSourceBusy, setUnitSourceBusy] = useState(false);
  const unitSourceLockRef = useRef(false);
  const unitSourceSessionRef = useRef(0);

  // Generation guard mirroring RecurringPanel's native loadGeneration contract:
  // a response from an abandoned load (owner switch, refresh, logout) never
  // paints, and a failed reload drops the previously painted summary instead
  // of exposing the previous owner's assets inside the error state.
  const generationRef = useRef(0);
  const ownerEpochRef = useRef(0);
  const ownerRef = useRef(ownerID);

  useEffect(() => () => {
    ++ownerEpochRef.current;
    ++correctionSessionRef.current;
    ++metadataSessionRef.current;
    ++unitSourceSessionRef.current;
  }, [ownerID]);

  const load = useCallback(async (): Promise<PortfolioSummary | null> => {
    const generation = ++generationRef.current;
    const ownerEpoch = ownerEpochRef.current;
    // A stale response is either from an abandoned load (refresh/owner switch)
    // or from an abandoned owner (prop-only switch, logout, session rotation).
    const stale = () => generationRef.current !== generation || ownerEpochRef.current !== ownerEpoch;
    setLoading(true);
    setError("");
    let nextSummary: PortfolioSummary;
    try {
      nextSummary = await fetchPortfolioSummary();
    } catch (nextError) {
      if (stale()) return null;
      // Drop the previous owner's summary and history instead of showing them
      // around an error banner.
      setSummary(null);
      setTradesByAsset({});
      setHistoryLoading(false);
      setError(nextError instanceof Error ? nextError.message : "Không thể tải danh mục đầu tư.");
      setLoading(false);
      return null;
    }
    if (stale()) return null;
    setSummary(nextSummary);
    setLoading(false);
    setHistoryLoading(true);
    // Per-asset history comes from its own owner-scoped route; the summary
    // repository does not populate `trades`. Late responses are discarded by
    // the same generation/owner guard before any row is painted.
    const historyResults = await Promise.allSettled(nextSummary.assets.map(asset => fetchPortfolioTrades(asset.id)));
    if (stale()) return null;
    const nextTrades: Record<string, PortfolioTrade[]> = {};
    let historyFailure = "";
    historyResults.forEach((result, index) => {
      const assetID = nextSummary.assets[index].id;
      if (result.status === "fulfilled") {
        nextTrades[assetID] = [...result.value].sort((left, right) => left.occurred_at.localeCompare(right.occurred_at) || left.id.localeCompare(right.id));
      } else if (!historyFailure) {
        historyFailure = result.reason instanceof Error ? result.reason.message : "Không thể tải lịch sử giao dịch.";
      }
    });
    setTradesByAsset(nextTrades);
    setHistoryLoading(false);
    if (historyFailure) setError(historyFailure);
    return nextSummary;
  }, []);

  // The catalog is backend-owned and only needed while the unit/source editor is
  // open. Capture the owner epoch so a late response cannot populate a newer
  // owner's editor.
  const loadCatalog = useCallback(async () => {
    const ownerEpoch = ownerEpochRef.current;
    setCatalogBusy(true);
    setCatalogError("");
    try {
      const nextCatalog = await fetchPortfolioCatalogConfig();
      if (ownerEpochRef.current !== ownerEpoch) return;
      setCatalog(nextCatalog);
    } catch (nextError) {
      if (ownerEpochRef.current !== ownerEpoch) return;
      setCatalogError(nextError instanceof Error ? nextError.message : "Danh mục loại tài sản chưa khả dụng trên máy chủ hiện tại.");
    } finally {
      if (ownerEpochRef.current === ownerEpoch) setCatalogBusy(false);
    }
  }, []);

  // Owner-scoped ledger options for optional wallet settlement. Loading is
  // lazy: it only starts when the owner turns settlement on, so portfolio-only
  // trade creation keeps its existing request surface. A late response from a
  // previous owner is discarded before it can paint a wallet or category.
  const loadSettlementOptions = useCallback(async () => {
    const ownerEpoch = ownerEpochRef.current;
    setSettlementOptionsStatus("loading");
    setSettlementOptionsError("");
    try {
      const [wallets, categories] = await Promise.all([fetchWallets(), fetchCategories()]);
      if (ownerEpochRef.current !== ownerEpoch) return;
      setSettlementOptions({ wallets, categories });
      setSettlementOptionsStatus("ready");
    } catch (nextError) {
      if (ownerEpochRef.current !== ownerEpoch) return;
      setSettlementOptions(null);
      setSettlementOptionsStatus("error");
      setSettlementOptionsError(nextError instanceof Error ? nextError.message : "Không thể tải ví và danh mục để liên kết dòng tiền.");
    }
  }, []);

  useEffect(() => {
    const ownerChanged = ownerRef.current !== ownerID;
    ownerRef.current = ownerID;
    if (ownerChanged) {
      // Drop every painted row (including trade history), form draft and
      // pending flag of the previous owner so nothing can repaint under the
      // new session.
      setSummary(null);
      setTradesByAsset({});
      setHistoryLoading(false);
      setError("");
      setAssetSheetOpen(false);
      setTradeSheetOpen(false);
      setAssetForm({ symbol: "", name: "", unit: "" });
      setAssetCreateError("");
      setAssetCreateNotice("");
      frozenAssetCreateRef.current = null;
      setTradeForm({ assetID: "", side: "buy", quantity: "", unitPrice: "", fee: "0", occurredAt: todayDateKey(timezone) });
      setTradeNotice("");
      frozenTradeCreateRef.current = null;
      // Drop the previous owner's settlement toggle, selections, options and
      // errors. A late option/write callback is invalidated by the owner epoch
      // before it can paint under the new owner.
      setSettlementEnabled(false);
      setSettlement(EMPTY_SETTLEMENT);
      setSettlementOptions(null);
      setSettlementOptionsStatus("idle");
      setSettlementOptionsError("");
      setPriceDrafts({});
      // Drop the correction editor, review and frozen retry identity of the
      // previous owner; its late callbacks are invalidated by the session id.
      correctionSessionRef.current += 1;
      correctionLockRef.current = false;
      frozenCorrectionRef.current = null;
      setCorrection(null);
      setCorrectionReview(null);
      setCorrectionError("");
      setCorrectionNotice("");
      setCorrectionBusy(false);
      setCorrectionFrozen(false);
      // Drop a prefilled rename draft, delete confirmation and their errors.
      metadataSessionRef.current += 1;
      metadataLockRef.current = false;
      setMetadataDraft(null);
      setMetadataError("");
      setMetadataBusy(false);
      setDeleteTarget(null);
      setDeleteError("");
      setDeleteBusy(false);
      // Drop the previous owner's unit/source draft, catalog and errors. Its
      // late callbacks are invalidated by the session id before the chain can
      // send the price-source write.
      unitSourceSessionRef.current += 1;
      unitSourceLockRef.current = false;
      setUnitSourceDraft(null);
      setUnitSourceError("");
      setUnitSourceBusy(false);
      setCatalog(null);
      setCatalogError("");
      setCatalogBusy(false);
      // Release the current owner's write lock without letting a late write
      // from the previous owner clear the next owner's lock (sequence ids).
      activeWriteRef.current = null;
      setSaving(false);
    }
    void load();
    void loadCatalog();
    return () => { ++generationRef.current; };
  }, [ownerID, refreshKey, load, loadCatalog]);

  const assets = summary?.assets ?? [];
  const selectedAsset = useMemo(() => assets.find(asset => asset.id === tradeForm.assetID), [assets, tradeForm.assetID]);

  const principalKind: "expense" | "income" = tradeForm.side === "buy" ? "expense" : "income";
  const principalCategoryLabel = tradeForm.side === "buy" ? "Danh mục vốn mua" : "Danh mục tiền bán";
  const settlementWallets = useMemo(() => eligibleSettlementWallets(settlementOptions?.wallets ?? []), [settlementOptions]);
  const settlementWallet = useMemo(() => settlementWallets.find(wallet => wallet.id === settlement.walletID), [settlementWallets, settlement.walletID]);
  const principalCategoryOptions = useMemo(() => settlementCategoryOptions(settlementOptions?.categories ?? [], settlementWallet, principalKind), [settlementOptions, settlementWallet, principalKind]);
  const feeCategoryOptions = useMemo(() => settlementCategoryOptions(settlementOptions?.categories ?? [], settlementWallet, "expense"), [settlementOptions, settlementWallet]);
  const tradeFeeValue = Number(tradeForm.fee.trim() || "0");
  const tradeFeeValid = Number.isSafeInteger(tradeFeeValue) && tradeFeeValue >= 0;
  const tradeFeePositive = tradeFeeValid && tradeFeeValue > 0;
  const settlementReady = !settlementEnabled || (
    settlementOptionsStatus === "ready" &&
    !!settlementWallet &&
    principalCategoryOptions.some(category => category.id === settlement.principalCategoryID) &&
    (!tradeFeePositive || feeCategoryOptions.some(category => category.id === settlement.feeCategoryID))
  );

  // Keep the selected wallet/categories valid after an option load, a side
  // change or a wallet change. Native prefills the first eligible option; the
  // updater recomputes from the latest state so a default queued by an earlier
  // render can never clobber a wallet the owner just picked.
  useEffect(() => {
    if (!settlementEnabled || !settlementOptions) return;
    const wallets = eligibleSettlementWallets(settlementOptions.wallets);
    const categories = settlementOptions.categories;
    setSettlement(current => {
      const wallet = wallets.find(entry => entry.id === current.walletID) ?? wallets[0];
      const walletID = wallet?.id ?? "";
      const principals = settlementCategoryOptions(categories, wallet, principalKind);
      const fees = settlementCategoryOptions(categories, wallet, "expense");
      const principalCategoryID = principals.some(entry => entry.id === current.principalCategoryID) ? current.principalCategoryID : (principals[0]?.id ?? "");
      const feeCategoryID = fees.some(entry => entry.id === current.feeCategoryID) ? current.feeCategoryID : (fees[0]?.id ?? "");
      if (current.walletID === walletID && current.principalCategoryID === principalCategoryID && current.feeCategoryID === feeCategoryID) return current;
      return { ...current, walletID, principalCategoryID, feeCategoryID };
    });
  }, [settlementEnabled, settlementOptions, settlement.walletID, settlement.principalCategoryID, settlement.feeCategoryID, principalKind]);

  const invalidateTradeCreate = () => {
    frozenTradeCreateRef.current = null;
    setTradeNotice("");
  };

  // A trade write freezes the exact canonical body/key for the whole request.
  // Allowing an edit mid-flight would either mutate the body under the retry
  // identity or let the confirmed response clear a draft the owner typed while
  // waiting. `saving` only disables the visible controls after a render, so the
  // handlers also refuse a same-tick synthetic change; `activeWriteRef` is the
  // synchronous truth and covers every write in this panel.
  const tradeDraftLocked = () => activeWriteRef.current !== null;

  const updateTradeForm = (patch: Partial<typeof tradeForm>) => {
    if (tradeDraftLocked()) return;
    // Any edit invalidates the frozen retry identity: the canonical body changed.
    invalidateTradeCreate();
    setTradeForm(current => ({ ...current, ...patch }));
  };

  const updateSettlement = (patch: Partial<SettlementDraft>) => {
    if (tradeDraftLocked()) return;
    invalidateTradeCreate();
    setSettlement(current => ({ ...current, ...patch }));
  };

  const toggleSettlement = (enabled: boolean) => {
    if (tradeDraftLocked()) return;
    invalidateTradeCreate();
    setSettlementEnabled(enabled);
    if (enabled && settlementOptionsStatus !== "ready" && settlementOptionsStatus !== "loading") {
      void loadSettlementOptions();
    }
  };

  const beginWrite = () => {
    if (activeWriteRef.current !== null) return null;
    const writeID = ++writeSequenceRef.current;
    activeWriteRef.current = writeID;
    return writeID;
  };
  const endWrite = (writeID: number) => {
    if (activeWriteRef.current === writeID) activeWriteRef.current = null;
  };

  const updateAssetForm = (patch: Partial<{ symbol: string; name: string; unit: string }>) => {
    // Any edit invalidates the frozen retry identity: the canonical body changed.
    frozenAssetCreateRef.current = null;
    setAssetCreateError("");
    setAssetCreateNotice("");
    setAssetForm(current => ({ ...current, ...patch }));
  };

  const addAsset = async () => {
    if (activeWriteRef.current !== null) return;
    const units = catalog?.asset_types.flatMap(type => type.units) ?? [];
    const draft = validateAssetCreate(assetForm.symbol, assetForm.name, assetForm.unit, units);
    if (typeof draft === "string") {
      setAssetCreateError(draft);
      return;
    }
    // Freeze the exact canonical body with one stable key. A retry after an
    // ambiguous response reuses the same body/key; an edit or owner switch
    // clears it first, so a new asset can never replay another draft's receipt.
    let frozen = frozenAssetCreateRef.current;
    if (!frozen || frozen.symbol !== draft.symbol || frozen.name !== draft.name || frozen.unit_label !== draft.unit_label) {
      frozen = { ...draft, key: crypto.randomUUID() };
      frozenAssetCreateRef.current = frozen;
    }
    const writeID = beginWrite();
    if (writeID === null) return;
    const ownerEpoch = ownerEpochRef.current;
    try {
      setSaving(true);
      setAssetCreateError("");
      setAssetCreateNotice("");
      const created = await createPortfolioAsset({ symbol: frozen.symbol, name: frozen.name, unit_label: frozen.unit_label }, frozen.key);
      if (ownerEpochRef.current !== ownerEpoch) return;
      // Only a server-confirmed create clears the draft/key and repaints.
      frozenAssetCreateRef.current = null;
      setAssetForm({ symbol: "", name: "", unit: "" });
      setAssetSheetOpen(false);
      setTradeForm(form => ({ ...form, assetID: form.assetID || created.id }));
      await load();
    } catch (nextError) {
      if (ownerEpochRef.current !== ownerEpoch) return;
      const message = nextError instanceof Error ? nextError.message : "Không thể thêm tài sản.";
      if (isAmbiguousMutationError(nextError)) {
        // The asset may already exist under this key; keep the frozen body/key
        // so the retry replays the receipt instead of creating a duplicate.
        setAssetCreateNotice("Không nhận được phản hồi chắc chắn từ máy chủ. Bản nháp được giữ nguyên; nhấn Thêm tài sản để thử lại bằng cùng mã chống trùng.");
      } else {
        // A definitive rejection created nothing, so the receipt is not reusable.
        frozenAssetCreateRef.current = null;
        if (nextError instanceof ApiError && nextError.status === 409) {
          setAssetCreateError(`Mã tài sản đã tồn tại trong danh mục (409): ${message} Chọn mã khác rồi thêm lại.`);
        } else {
          setAssetCreateError(`Không thể thêm tài sản. Kiểm tra mã, tên và đơn vị rồi thử lại. ${message}`);
        }
      }
    } finally {
      endWrite(writeID);
      if (ownerEpochRef.current === ownerEpoch) setSaving(false);
    }
  };

  const addTrade = async () => {
    if (activeWriteRef.current !== null || !tradeForm.assetID || !tradeForm.quantity.trim() || !tradeForm.unitPrice.trim() || !tradeForm.occurredAt) return;
    const quantity = tradeForm.quantity.trim().replace(",", ".");
    if (!/^\d+(?:\.\d{1,8})?$/.test(quantity) || Number(quantity) <= 0) {
      setError("Khối lượng phải là số thập phân dương, tối đa 8 chữ số sau dấu phẩy.");
      return;
    }
    const unitPrice = Number(tradeForm.unitPrice.trim());
    const feeText = tradeForm.fee.trim();
    const fee = feeText === "" ? 0 : Number(feeText);
    if (!Number.isSafeInteger(unitPrice) || unitPrice < 0 || !Number.isSafeInteger(fee) || fee < 0) {
      setError("Giá và phí phải là số nguyên VND không âm.");
      return;
    }
    // Positive quantity is encoded at account-local noon, not browser-local noon.
    let occurredAt: string;
    try {
      occurredAt = instantFromLocalDateTime(`${tradeForm.occurredAt}T12:00:00`, timezone);
    } catch {
      setError("Ngày giao dịch không hợp lệ trong múi giờ tài khoản.");
      return;
    }
    let settlementInput: PortfolioTradeSettlementInput | undefined;
    if (settlementEnabled) {
      if (settlementOptionsStatus !== "ready") {
        setError("Chưa tải được ví và danh mục để liên kết dòng tiền. Tải lại rồi thử lại.");
        return;
      }
      const wallet = settlementWallets.find(entry => entry.id === settlement.walletID);
      if (!wallet) {
        setError("Chọn ví VND không phải thẻ tín dụng để liên kết dòng tiền.");
        return;
      }
      const principals = settlementCategoryOptions(settlementOptions?.categories ?? [], wallet, principalKind);
      if (!principals.some(category => category.id === settlement.principalCategoryID)) {
        setError(tradeForm.side === "buy" ? "Chọn danh mục vốn mua (chi) hợp lệ cho ví đã chọn." : "Chọn danh mục tiền bán (thu) hợp lệ cho ví đã chọn.");
        return;
      }
      if (fee > 0) {
        const fees = settlementCategoryOptions(settlementOptions?.categories ?? [], wallet, "expense");
        if (!fees.some(category => category.id === settlement.feeCategoryID)) {
          setError("Chọn danh mục phí (chi) hợp lệ cho ví đã chọn.");
          return;
        }
      }
      settlementInput = buildTradeSettlement(settlement, wallet.id, settlement.principalCategoryID, settlement.feeCategoryID, fee);
    }
    const body: PortfolioTradeInput = {
      side: tradeForm.side,
      quantity,
      unit_price: unitPrice,
      fee,
      occurred_at: occurredAt,
      ...(settlementInput ? { settlement: settlementInput } : {}),
    };
    // Freeze the exact canonical body with one stable key. A retry after an
    // ambiguous response reuses the same body/key; an edit or owner switch
    // clears it first, so a retry can never append a second trade.
    const canonical = JSON.stringify(body);
    let frozen = frozenTradeCreateRef.current;
    if (!frozen || frozen.assetID !== tradeForm.assetID || frozen.json !== canonical) {
      frozen = { assetID: tradeForm.assetID, body, json: canonical, key: crypto.randomUUID() };
      frozenTradeCreateRef.current = frozen;
    }
    // Lock before the request starts so repeated clicks in the same tick
    // cannot submit the same trade twice.
    const writeID = beginWrite();
    if (writeID === null) return;
    const ownerEpoch = ownerEpochRef.current;
    try {
      setSaving(true);
      setError("");
      setTradeNotice("");
      await createPortfolioTrade(frozen.assetID, frozen.body, frozen.key);
      if (ownerEpochRef.current !== ownerEpoch) return;
      // Only a server-confirmed create clears the draft/key and repaints.
      frozenTradeCreateRef.current = null;
      setTradeForm(form => ({ ...form, quantity: "", unitPrice: "", fee: "0" }));
      // The opt-in editor resets after a confirmed trade, matching native.
      setSettlementEnabled(false);
      setSettlement(EMPTY_SETTLEMENT);
      setTradeNotice("");
      setTradeSheetOpen(false);
      // Reload both the summary and every per-asset history so the painted
      // position and the chronological trade list reflect the server.
      await load();
    } catch (nextError) {
      if (ownerEpochRef.current !== ownerEpoch) return;
      const message = nextError instanceof Error ? nextError.message : "Không thể lưu giao dịch danh mục.";
      if (isAmbiguousMutationError(nextError)) {
        // The trade may already exist under this key; keep the frozen body/key
        // so the retry replays the receipt instead of appending a duplicate.
        setTradeNotice("Không nhận được phản hồi chắc chắn từ máy chủ. Bản nháp được giữ nguyên; nhấn Lưu giao dịch để thử lại bằng cùng mã chống trùng.");
      } else {
        // A definitive rejection created nothing, so the receipt is not reusable.
        frozenTradeCreateRef.current = null;
        setTradeNotice("");
        if (nextError instanceof ApiError && nextError.status === 409) {
          setError(`Không thể ghi giao dịch (409): ${message} Bản nháp vẫn được giữ; hãy kiểm tra lại vị thế rồi thử lại.`);
        } else {
          setError(`Không thể ghi giao dịch danh mục. ${message}`);
        }
      }
    } finally {
      endWrite(writeID);
      if (ownerEpochRef.current === ownerEpoch) setSaving(false);
    }
  };

  const savePrice = async (asset: PortfolioAsset) => {
    if (activeWriteRef.current !== null) return;
    const value = priceDrafts[asset.id]?.trim() ?? "";
    if (value !== "" && (!Number.isSafeInteger(Number(value)) || Number(value) < 0)) {
      setError("Giá hiện tại phải là số nguyên VND không âm.");
      return;
    }
    const writeID = beginWrite();
    if (writeID === null) return;
    const ownerEpoch = ownerEpochRef.current;
    try {
      setSaving(true);
      await updatePortfolioPrice(asset.id, value === "" ? null : Number(value));
      if (ownerEpochRef.current !== ownerEpoch) return;
      await load();
    } catch (nextError) {
      if (ownerEpochRef.current !== ownerEpoch) return;
      setError(nextError instanceof Error ? nextError.message : "Không thể cập nhật giá.");
    } finally {
      endWrite(writeID);
      if (ownerEpochRef.current === ownerEpoch) setSaving(false);
    }
  };

  const openAssetMetadata = (asset: PortfolioAsset) => {
    if (activeWriteRef.current !== null) return;
    metadataSessionRef.current += 1;
    metadataLockRef.current = false;
    setMetadataError("");
    setMetadataDraft({ assetID: asset.id, symbol: asset.symbol, name: asset.name });
  };

  const updateAssetMetadata = (patch: Partial<AssetMetadataDraft>) => {
    if (metadataBusy) return;
    setMetadataError("");
    setMetadataDraft(current => current ? { ...current, ...patch } : current);
  };

  const closeAssetMetadata = () => {
    if (metadataBusy) return;
    metadataSessionRef.current += 1;
    setMetadataDraft(null);
    setMetadataError("");
  };

  const saveAssetMetadata = async () => {
    if (!metadataDraft || metadataLockRef.current || activeWriteRef.current !== null) return;
    const draft = validateAssetMetadata(metadataDraft.symbol, metadataDraft.name);
    if (typeof draft === "string") {
      setMetadataError(draft);
      return;
    }
    const writeID = beginWrite();
    if (writeID === null) return;
    const ownerEpoch = ownerEpochRef.current;
    const sessionID = metadataSessionRef.current;
    metadataLockRef.current = true;
    setMetadataBusy(true);
    setSaving(true);
    setMetadataError("");
    try {
      await updatePortfolioAsset(metadataDraft.assetID, draft);
      if (ownerEpochRef.current !== ownerEpoch || metadataSessionRef.current !== sessionID) return;
      // Only a server-confirmed rename closes the editor and repaints metadata.
      setMetadataDraft(null);
      await load();
    } catch (nextError) {
      if (ownerEpochRef.current !== ownerEpoch || metadataSessionRef.current !== sessionID) return;
      const message = nextError instanceof Error ? nextError.message : "Không thể sửa tài sản.";
      if (nextError instanceof ApiError && nextError.status === 409) {
        setMetadataError(`Mã tài sản đã tồn tại trong danh mục (409): ${message} Chọn mã khác rồi lưu lại.`);
      } else {
        setMetadataError(`Không thể sửa tài sản. Kiểm tra mã/tên rồi thử lại. ${message}`);
      }
    } finally {
      endWrite(writeID);
      if (ownerEpochRef.current === ownerEpoch) {
        metadataLockRef.current = false;
        setMetadataBusy(false);
        setSaving(false);
      }
    }
  };

  // Deletion is offered only after the owner-scoped history loaded and is
  // empty. A failed or pending history read keeps the destructive action
  // hidden instead of guessing that the asset is unused.
  const openDeleteAsset = (asset: PortfolioAsset) => {
    if (activeWriteRef.current !== null) return;
    metadataSessionRef.current += 1;
    setDeleteError("");
    setDeleteTarget(asset);
  };

  const closeDeleteAsset = () => {
    if (deleteBusy) return;
    metadataSessionRef.current += 1;
    setDeleteTarget(null);
    setDeleteError("");
  };

  const confirmDeleteAsset = async () => {
    if (!deleteTarget || metadataLockRef.current || activeWriteRef.current !== null) return;
    const writeID = beginWrite();
    if (writeID === null) return;
    const ownerEpoch = ownerEpochRef.current;
    const sessionID = metadataSessionRef.current;
    metadataLockRef.current = true;
    setDeleteBusy(true);
    setSaving(true);
    setDeleteError("");
    try {
      // No optimistic removal: the card stays until the server confirms 204.
      await deletePortfolioAsset(deleteTarget.id);
      if (ownerEpochRef.current !== ownerEpoch || metadataSessionRef.current !== sessionID) return;
      setDeleteTarget(null);
      await load();
    } catch (nextError) {
      if (ownerEpochRef.current !== ownerEpoch || metadataSessionRef.current !== sessionID) return;
      const message = nextError instanceof Error ? nextError.message : "Không thể xóa tài sản.";
      if (nextError instanceof ApiError && (nextError.status === 409 || nextError.status === 404)) {
        // The server refused to delete (or already lost) this asset, so the
        // existing card and its history must remain. Re-read the owner-scoped
        // summary/history to reconcile the affordance instead of hiding it.
        setDeleteError(nextError.status === 409
          ? `Tài sản đã có giao dịch nên không thể xóa (409). ${message} Lịch sử được giữ nguyên; hãy dùng giao dịch bù trừ.`
          : `Tài sản không còn tồn tại (404). ${message} Danh mục sẽ được tải lại.`);
        await load();
      } else {
        setDeleteError(`Không thể xóa tài sản. ${message}`);
      }
    } finally {
      endWrite(writeID);
      if (ownerEpochRef.current === ownerEpoch) {
        metadataLockRef.current = false;
        setDeleteBusy(false);
        setSaving(false);
      }
    }
  };

  const openUnitSource = (asset: PortfolioAsset) => {
    if (activeWriteRef.current !== null) return;
    unitSourceSessionRef.current += 1;
    unitSourceLockRef.current = false;
    setUnitSourceError("");
    setUnitSourceDraft(unitSourceDraftForAsset(asset));
    // The panel already loads the catalog for asset creation. Reuse it (or the
    // in-flight load) instead of refetching; the sheet still offers an explicit
    // reload, and an absent/failed catalog is fetched here.
    if (!catalog && !catalogBusy) void loadCatalog();
  };

  const updateUnitSource = (patch: Partial<UnitSourceDraft>) => {
    if (unitSourceBusy) return;
    setUnitSourceError("");
    setUnitSourceDraft(current => {
      if (!current) return current;
      const next = { ...current, ...patch };
      if (patch.unit !== undefined) {
        const product = catalog?.products.find(entry => entry.id === next.productID);
        if (product && !isCompatibleMarketProduct(product, next.unit)) next.productID = "";
      }
      return next;
    });
  };

  const closeUnitSource = () => {
    if (unitSourceBusy) return;
    unitSourceSessionRef.current += 1;
    setUnitSourceDraft(null);
    setUnitSourceError("");
  };

  const saveUnitSource = async () => {
    const draft = unitSourceDraft;
    if (!draft || unitSourceLockRef.current || activeWriteRef.current !== null) return;
    const asset = assets.find(entry => entry.id === draft.assetID);
    if (!asset || !Number.isSafeInteger(asset.version) || asset.version <= 0) {
      setUnitSourceError("Tài sản chưa có phiên bản hiện tại. Hãy làm mới danh mục rồi thử lại.");
      return;
    }
    const unit = draft.unit.trim();
    if (!unit) {
      setUnitSourceError("Chọn một đơn vị từ danh mục.");
      return;
    }
    const selectedProduct = (catalog?.products ?? []).find(product => product.id === draft.productID && isCompatibleMarketProduct(product, unit));
    if (draft.mode === "automatic" && !selectedProduct) {
      setUnitSourceError("Chọn một nguồn giá tự động khớp đơn vị hoặc chuyển sang Nhập thủ công.");
      return;
    }
    const writeID = beginWrite();
    if (writeID === null) return;
    const ownerEpoch = ownerEpochRef.current;
    const sessionID = unitSourceSessionRef.current;
    unitSourceLockRef.current = true;
    setUnitSourceBusy(true);
    setSaving(true);
    setUnitSourceError("");

    const refillFromServer = (reloaded: PortfolioSummary | null) => {
      const restored = reloaded?.assets.find(entry => entry.id === draft.assetID);
      setUnitSourceDraft(current => {
        if (!current || current.assetID !== draft.assetID) return current;
        return restored ? unitSourceDraftForAsset(restored) : null;
      });
    };

    try {
      let confirmed: PortfolioAsset;
      try {
        confirmed = await updatePortfolioAssetUnit(draft.assetID, { expected_version: asset.version, unit_label: unit });
      } catch (nextError) {
        if (ownerEpochRef.current !== ownerEpoch || unitSourceSessionRef.current !== sessionID) return;
        const message = describeUnitSourceFailure(nextError, "unit");
        setUnitSourceError(message);
        const reloaded = await load();
        if (ownerEpochRef.current !== ownerEpoch || unitSourceSessionRef.current !== sessionID) return;
        refillFromServer(reloaded);
        return;
      }
      if (ownerEpochRef.current !== ownerEpoch || unitSourceSessionRef.current !== sessionID) return;
      const nextVersion = confirmed.version;
      if (!Number.isSafeInteger(nextVersion) || nextVersion <= 0) {
        const message = describeUnitSourceFailure(new Error("Máy chủ không trả về phiên bản tài sản sau khi lưu đơn vị."), "source");
        setUnitSourceError(message);
        const reloaded = await load();
        if (ownerEpochRef.current !== ownerEpoch || unitSourceSessionRef.current !== sessionID) return;
        refillFromServer(reloaded);
        return;
      }
      let sourceInput: PortfolioPriceSourceUpdate;
      if (draft.mode === "automatic" && selectedProduct) {
        sourceInput = { expected_version: nextVersion, price_mode: "automatic", product_id: selectedProduct.id };
      } else {
        sourceInput = { expected_version: nextVersion, price_mode: "manual" };
      }
      try {
        await updatePortfolioPriceSource(draft.assetID, sourceInput);
      } catch (nextError) {
        if (ownerEpochRef.current !== ownerEpoch || unitSourceSessionRef.current !== sessionID) return;
        const message = describeUnitSourceFailure(nextError, "source");
        setUnitSourceError(message);
        const reloaded = await load();
        if (ownerEpochRef.current !== ownerEpoch || unitSourceSessionRef.current !== sessionID) return;
        refillFromServer(reloaded);
        return;
      }
      if (ownerEpochRef.current !== ownerEpoch || unitSourceSessionRef.current !== sessionID) return;
      // Both server writes succeeded; only now may the editor close and the
      // owner-scoped summary/history repaint.
      unitSourceSessionRef.current += 1;
      setUnitSourceDraft(null);
      await load();
    } finally {
      endWrite(writeID);
      if (ownerEpochRef.current === ownerEpoch) {
        unitSourceLockRef.current = false;
        setUnitSourceBusy(false);
        setSaving(false);
      }
    }
  };

  const openCorrection = (asset: PortfolioAsset, trade: PortfolioTrade, operation: CorrectionOperation) => {
    if (activeWriteRef.current !== null) return;
    correctionSessionRef.current += 1;
    correctionLockRef.current = false;
    frozenCorrectionRef.current = null;
    setCorrectionReview(null);
    setCorrectionError("");
    setCorrectionNotice("");
    setCorrectionFrozen(false);
    setCorrection({
      assetID: asset.id,
      sourceTrade: trade,
      operation,
      // Immutable source fields are prefilled for replace; void ignores them.
      side: trade.side,
      quantity: trade.quantity,
      unitPrice: String(trade.unit_price),
      fee: String(trade.fee),
      occurredOn: dateKeyAt(trade.occurred_at, timezone) ?? today,
      note: trade.note ?? "",
      reason: "",
    });
  };

  const updateCorrection = (patch: Partial<CorrectionDraft>) => {
    if (correctionFrozen) return;
    // Editing after a review invalidates that review before the first commit.
    correctionSessionRef.current += 1;
    frozenCorrectionRef.current = null;
    setCorrectionReview(null);
    setCorrectionError("");
    setCorrectionNotice("");
    setCorrection(current => current ? { ...current, ...patch } : current);
  };

  const closeCorrection = () => {
    correctionSessionRef.current += 1;
    correctionLockRef.current = false;
    frozenCorrectionRef.current = null;
    setCorrection(null);
    setCorrectionReview(null);
    setCorrectionError("");
    setCorrectionNotice("");
    setCorrectionFrozen(false);
  };

  // While a lost/ambiguous commit is frozen, the only safe exits are a keyed
  // retry or an owner switch/logout (which tears the panel down). Dismissing
  // the sheet would discard the retry identity and could double-apply the
  // revision under a new key.
  const requestCloseCorrection = () => {
    if (correctionFrozen) return;
    closeCorrection();
  };

  const previewCorrection = async () => {
    if (!correction || correctionLockRef.current || activeWriteRef.current !== null) return;
    // An ambiguous commit may already own the server receipt; retry that exact
    // body/key instead of building a second review with a new identity.
    if (frozenCorrectionRef.current) {
      setCorrectionNotice("Lần xác nhận trước chưa có kết quả chắc chắn. Nhấn Xác nhận sửa để thử lại bằng cùng mã chống trùng.");
      return;
    }
    const asset = assets.find(entry => entry.id === correction.assetID);
    if (!asset || typeof asset.version !== "number") {
      setCorrectionError("Chưa có phiên bản tài sản hiện tại. Làm mới danh mục rồi thử lại.");
      return;
    }
    const body = buildCorrectionBody(correction, asset.version, timezone);
    if (typeof body === "string") {
      setCorrectionError(body);
      return;
    }
    const ownerEpoch = ownerEpochRef.current;
    const sessionID = correctionSessionRef.current;
    correctionLockRef.current = true;
    setCorrectionBusy(true);
    setCorrectionError("");
    setCorrectionNotice("");
    try {
      const result = await previewPortfolioTradeCorrection(correction.assetID, body);
      if (ownerEpochRef.current !== ownerEpoch || correctionSessionRef.current !== sessionID) return;
      setCorrectionReview({ assetID: correction.assetID, body, result });
    } catch (nextError) {
      if (ownerEpochRef.current !== ownerEpoch || correctionSessionRef.current !== sessionID) return;
      setCorrectionError(nextError instanceof Error ? nextError.message : "Không thể xem trước thay đổi.");
    } finally {
      if (ownerEpochRef.current === ownerEpoch) {
        correctionLockRef.current = false;
        setCorrectionBusy(false);
      }
    }
  };

  const commitCorrection = async () => {
    if (!correction || !correctionReview || correctionLockRef.current || activeWriteRef.current !== null) return;
    // Freeze the reviewed body with one idempotency key. A retry after a lost
    // or ambiguous response reuses this exact pair; only an explicit edit or a
    // definitive rejection drops it.
    let frozen = frozenCorrectionRef.current;
    if (!frozen) {
      frozen = { assetID: correction.assetID, body: correctionReview.body, key: crypto.randomUUID() };
      frozenCorrectionRef.current = frozen;
      setCorrectionFrozen(true);
    }
    const writeID = beginWrite();
    if (writeID === null) return;
    const ownerEpoch = ownerEpochRef.current;
    const sessionID = correctionSessionRef.current;
    correctionLockRef.current = true;
    setCorrectionBusy(true);
    setSaving(true);
    setCorrectionError("");
    setCorrectionNotice("");
    try {
      await commitPortfolioTradeCorrection(frozen.assetID, frozen.body, frozen.key);
      if (ownerEpochRef.current !== ownerEpoch || correctionSessionRef.current !== sessionID) return;
      frozenCorrectionRef.current = null;
      closeCorrection();
      // A committed correction changes the position and the replayed history.
      await load();
    } catch (nextError) {
      if (ownerEpochRef.current !== ownerEpoch || correctionSessionRef.current !== sessionID) return;
      const message = nextError instanceof Error ? nextError.message : "Không thể xác nhận sửa giao dịch.";
      if (isAmbiguousMutationError(nextError)) {
        setCorrectionNotice("Không nhận được phản hồi chắc chắn từ máy chủ. Bản nháp được giữ nguyên; nhấn Xác nhận sửa để thử lại bằng cùng mã chống trùng. Không thể đóng trình sửa cho đến khi lần thử lại có kết quả.");
      } else {
        // The server rejected the reviewed body, so that review is no longer
        // confirmable; the draft stays for correction.
        frozenCorrectionRef.current = null;
        setCorrectionFrozen(false);
        setCorrectionReview(null);
        if (nextError instanceof ApiError && nextError.status === 409) {
          setCorrectionError(`Xung đột phiên bản (409): ${message} Bản nháp vẫn được giữ; hãy làm mới danh mục rồi xem lại thay đổi trước khi xác nhận.`);
        } else {
          setCorrectionError(message);
        }
      }
    } finally {
      endWrite(writeID);
      if (ownerEpochRef.current === ownerEpoch) {
        correctionLockRef.current = false;
        setCorrectionBusy(false);
        setSaving(false);
      }
    }
  };

  if (loading && !summary) return <StatusMessage>Đang tải danh mục đầu tư...</StatusMessage>;
  if (!summary) return <div className="space-y-3"><StatusMessage tone="danger">{error || "Không thể tải danh mục đầu tư."}</StatusMessage><BaseButton variant="ghost" onClick={() => void load()}>Thử lại</BaseButton></div>;

  const unitSourceAsset = unitSourceDraft ? assets.find(asset => asset.id === unitSourceDraft.assetID) : undefined;
  const assetCreateUnits = catalog ? catalog.asset_types.flatMap(type => type.units) : [];
  const assetCreateDraft = validateAssetCreate(assetForm.symbol, assetForm.name, assetForm.unit, assetCreateUnits);
  const assetCreateReady = typeof assetCreateDraft !== "string";
  const assetCatalogEmpty = !!catalog && assetCreateUnits.length === 0;
  const assetCatalogLoading = !catalogError && (!catalog || catalogBusy);

  const openTradeSheet = (assetID?: string) => {
    if (assetID) {
      updateTradeForm({ assetID });
    }
    setError("");
    setTradeSheetOpen(true);
  };

  return <section className="space-y-3">
    <header className="grid grid-cols-[1fr_auto] items-center gap-2"><div><Text as="h1" size="lg" weight="bold">Tài sản tích lũy</Text><Text size="sm" tone="secondary">Theo dõi mua bán và lãi/lỗ theo giá mua vào</Text></div><BaseButton variant="chip" size="sm" onClick={() => void load()}>Làm mới</BaseButton></header>
    {error && !tradeSheetOpen ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
    <SurfaceCard radius="reference" padding="md">
      <SectionTitle title="Tổng danh mục" />
      <div className="mt-3 grid grid-cols-2 gap-2"><Metric label="Giá vốn" value={summary.total_cost_basis} /><Metric label="Giá trị hiện tại" value={summary.total_market_value} unknown={summary.total_market_value == null} /><Metric label="Lãi/lỗ chưa thực hiện" value={summary.total_unrealized_pnl} unknown={summary.total_unrealized_pnl == null} /></div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <BaseButton variant="secondary" size="sm" aria-label="Mở thêm tài sản" disabled={saving} onClick={() => { setAssetCreateError(""); setAssetSheetOpen(true); }}><Plus size={16} />Thêm tài sản</BaseButton>
        <BaseButton size="sm" aria-label="Mở ghi giao dịch" disabled={saving || assets.length === 0} onClick={() => openTradeSheet()}><Plus size={16} />Ghi giao dịch</BaseButton>
      </div>
    </SurfaceCard>
    {assets.length === 0 ? <StatusMessage variant="plain">Chưa có tài sản. Nhấn “Thêm tài sản” để bắt đầu ghi lịch sử mua bán.</StatusMessage> : <div className="space-y-3">{assets.map(asset => <AssetCard key={asset.id} asset={asset} position={summary.positions.find(position => position.asset_id === asset.id)} trades={tradesByAsset[asset.id]} historyLoading={historyLoading} timezone={timezone} priceDraft={priceDrafts[asset.id] ?? (asset.latest_price != null ? String(asset.latest_price) : "")} onPriceDraft={value => setPriceDrafts(current => ({ ...current, [asset.id]: value }))} onSavePrice={() => void savePrice(asset)} onAddTrade={() => openTradeSheet(asset.id)} correctionDisabled={saving || correctionBusy} onCorrect={(trade, operation) => openCorrection(asset, trade, operation)} actionsDisabled={saving || correctionBusy || metadataBusy || deleteBusy || unitSourceBusy} canDelete={Array.isArray(tradesByAsset[asset.id]) && tradesByAsset[asset.id].length === 0} onEdit={() => openAssetMetadata(asset)} onEditUnitSource={() => openUnitSource(asset)} onDelete={() => openDeleteAsset(asset)} />)}</div>}
    {assetSheetOpen ? (
      <BaseBottomSheet
        presentation="form"
        title="Thêm tài sản"
        closeLabel="Hủy"
        closingDisabled={saving}
        onClose={() => { if (!saving) setAssetSheetOpen(false); }}
        footer={<BaseButton className="w-full" size="lg" aria-label="Xác nhận thêm tài sản" disabled={saving || !assetCreateReady} loading={saving} onClick={() => void addAsset()}>Thêm tài sản</BaseButton>}
      >
        <SurfaceCard tone="form" padding="md">
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Mã"><BaseTextInput aria-label="Mã tài sản mới" value={assetForm.symbol} disabled={saving} onChange={event => updateAssetForm({ symbol: event.target.value })} placeholder="VN30F" /></FormField>
              <FormField label="Tên"><BaseTextInput aria-label="Tên tài sản mới" value={assetForm.name} disabled={saving} onChange={event => updateAssetForm({ name: event.target.value })} placeholder="Quỹ chỉ số" /></FormField>
            </div>
            <FormField label="Đơn vị"><BaseSelect aria-label="Đơn vị tài sản mới" value={assetForm.unit} disabled={saving || !catalog || assetCatalogEmpty || catalogBusy} onChange={event => updateAssetForm({ unit: event.target.value })}><option value="">Chọn đơn vị</option>{assetCreateUnits.map(unit => <option key={unit.code} value={unit.code}>{unit.label}</option>)}</BaseSelect></FormField>
            {assetCatalogLoading ? <StatusMessage variant="plain">Đang tải danh mục đơn vị...</StatusMessage> : null}
            {assetCatalogEmpty ? <StatusMessage variant="plain">Danh mục chưa có đơn vị khả dụng. Tải lại danh mục rồi thử lại.</StatusMessage> : null}
            {catalogError ? <StatusMessage tone="danger">{catalogError}</StatusMessage> : null}
            {!assetCatalogLoading ? <BaseButton variant="ghost" size="sm" disabled={catalogBusy} onClick={() => void loadCatalog()}>{catalogBusy ? "Đang tải danh mục..." : "Tải lại danh mục"}</BaseButton> : null}
            {!assetCreateReady && (assetForm.symbol.trim() || assetForm.name.trim()) ? <StatusMessage variant="plain" tone="danger">{assetCreateDraft}</StatusMessage> : null}
            {assetCreateError ? <StatusMessage tone="danger">{assetCreateError}</StatusMessage> : null}
            {assetCreateNotice ? <StatusMessage>{assetCreateNotice}</StatusMessage> : null}
          </div>
        </SurfaceCard>
      </BaseBottomSheet>
    ) : null}
    {tradeSheetOpen ? (
      <BaseBottomSheet
        presentation="form"
        title="Ghi giao dịch"
        closeLabel="Hủy"
        closingDisabled={saving}
        onClose={() => { if (!saving) setTradeSheetOpen(false); }}
        footer={<BaseButton className="w-full" size="lg" aria-label="Lưu giao dịch" disabled={saving || !selectedAsset || !tradeForm.quantity.trim() || !tradeForm.unitPrice.trim() || !tradeForm.occurredAt || (settlementEnabled && !settlementReady)} loading={saving} onClick={() => void addTrade()}>Lưu giao dịch</BaseButton>}
      >
        <div className="space-y-3">
          {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
          <SurfaceCard tone="form" padding="md">
            <div className="space-y-3">
              <FormField label="Tài sản"><BaseSelect value={tradeForm.assetID} disabled={saving} onChange={event => updateTradeForm({ assetID: event.target.value })}><option value="">Chọn tài sản</option>{assets.map(asset => <option key={asset.id} value={asset.id}>{asset.symbol} · {asset.name}</option>)}</BaseSelect></FormField>
              <div className="grid grid-cols-2 gap-3">
                <FormField label="Loại"><BaseSelect value={tradeForm.side} disabled={saving} onChange={event => updateTradeForm({ side: event.target.value as "buy" | "sell" })}><option value="buy">Mua</option><option value="sell">Bán</option></BaseSelect></FormField>
                <FormField label="Khối lượng"><BaseTextInput value={tradeForm.quantity} disabled={saving} onChange={event => updateTradeForm({ quantity: event.target.value })} inputMode="decimal" placeholder="1.5" /></FormField>
              </div>
              <AmountField compact label="Giá đơn vị" ariaLabel="Giá đơn vị" value={tradeForm.unitPrice} disabled={saving} placeholder="100.000" onChange={unitPrice => updateTradeForm({ unitPrice })} />
              <Text size="xs" tone="secondary">{tradeForm.side === "buy" ? "Nhập giá cửa hàng bán ra (giá bạn thực mua)." : "Nhập giá cửa hàng mua lại (giá bạn thực bán)."}</Text>
              <AmountField compact label="Phí" ariaLabel="Phí" value={tradeForm.fee} disabled={saving} placeholder="0" onChange={fee => updateTradeForm({ fee })} />
              <FormField label="Ngày"><BaseTextInput type="date" value={tradeForm.occurredAt} disabled={saving} onChange={event => updateTradeForm({ occurredAt: event.target.value })} /></FormField>
              <BaseSwitch label={tradeForm.side === "buy" ? "Trừ tiền từ ví" : "Cộng tiền vào ví"} checked={settlementEnabled} disabled={saving} onChange={event => toggleSettlement(event.target.checked)} />
              {settlementEnabled ? <div className="space-y-3">
                {settlementOptionsStatus === "loading" ? <StatusMessage variant="plain">Đang tải ví và danh mục để liên kết dòng tiền...</StatusMessage> : null}
                {settlementOptionsStatus === "error" ? <StatusMessage tone="danger">{settlementOptionsError || "Không thể tải ví và danh mục để liên kết dòng tiền."}</StatusMessage> : null}
                {settlementOptionsStatus === "ready" && settlementWallets.length === 0 ? <StatusMessage variant="plain">Chưa có ví VND nào có thể liên kết. Tạo ví VND (không phải thẻ tín dụng) trước khi bật liên kết ví.</StatusMessage> : null}
                <FormField label="Ví VND"><BaseSelect aria-label="Ví VND" value={settlement.walletID} disabled={saving || settlementOptionsStatus !== "ready" || settlementWallets.length === 0} onChange={event => updateSettlement({ walletID: event.target.value })}><option value="">Chọn ví</option>{settlementWallets.map(wallet => <option key={wallet.id} value={wallet.id}>{wallet.name}</option>)}</BaseSelect></FormField>
                <FormField label={principalCategoryLabel}><BaseSelect aria-label={principalCategoryLabel} value={settlement.principalCategoryID} disabled={saving || settlementOptionsStatus !== "ready" || !settlementWallet} onChange={event => updateSettlement({ principalCategoryID: event.target.value })}><option value="">Chọn danh mục</option>{principalCategoryOptions.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</BaseSelect></FormField>
                {settlementOptionsStatus === "ready" && settlementWallet && principalCategoryOptions.length === 0 ? <StatusMessage variant="plain">Ví đã chọn chưa có danh mục {tradeForm.side === "buy" ? "chi (vốn mua)" : "thu (tiền bán)"} đang hoạt động và áp dụng cho ví này.</StatusMessage> : null}
                <BaseSwitch label="Tính dòng vốn vào báo cáo" checked={settlement.principalIncludedInReports} disabled={saving} onChange={event => updateSettlement({ principalIncludedInReports: event.target.checked })} />
                {tradeFeePositive ? <>
                  <FormField label="Danh mục phí"><BaseSelect aria-label="Danh mục phí" value={settlement.feeCategoryID} disabled={saving || settlementOptionsStatus !== "ready" || !settlementWallet} onChange={event => updateSettlement({ feeCategoryID: event.target.value })}><option value="">Chọn danh mục phí</option>{feeCategoryOptions.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}</BaseSelect></FormField>
                  {settlementOptionsStatus === "ready" && settlementWallet && feeCategoryOptions.length === 0 ? <StatusMessage variant="plain">Ví đã chọn chưa có danh mục chi (phí) đang hoạt động và áp dụng cho ví này.</StatusMessage> : null}
                  <BaseSwitch label="Tính phí vào báo cáo" checked={settlement.feeIncludedInReports} disabled={saving} onChange={event => updateSettlement({ feeIncludedInReports: event.target.checked })} />
                </> : null}
                {settlementOptionsStatus !== "loading" ? <BaseButton variant="ghost" size="sm" disabled={saving} onClick={() => void loadSettlementOptions()}>Tải lại ví và danh mục</BaseButton> : null}
              </div> : null}
              {tradeNotice ? <StatusMessage>{tradeNotice}</StatusMessage> : null}
            </div>
          </SurfaceCard>
        </div>
      </BaseBottomSheet>
    ) : null}
    {metadataDraft ? <AssetMetadataSheet draft={metadataDraft} error={metadataError} busy={metadataBusy} onChange={updateAssetMetadata} onSave={() => void saveAssetMetadata()} onClose={closeAssetMetadata} /> : null}
    {deleteTarget ? <PortfolioDeleteConfirm asset={deleteTarget} error={deleteError} busy={deleteBusy} onCancel={closeDeleteAsset} onConfirm={() => void confirmDeleteAsset()} /> : null}
    {unitSourceDraft && unitSourceAsset ? <UnitSourceSheet asset={unitSourceAsset} draft={unitSourceDraft} catalog={catalog} catalogError={catalogError} catalogBusy={catalogBusy} error={unitSourceError} busy={unitSourceBusy} onChange={updateUnitSource} onReloadCatalog={() => void loadCatalog()} onSave={() => void saveUnitSource()} onClose={closeUnitSource} /> : null}
    {correction ? <CorrectionSheet draft={correction} review={correctionReview} error={correctionError} notice={correctionNotice} busy={correctionBusy} frozen={correctionFrozen} timezone={timezone} onChange={updateCorrection} onPreview={() => void previewCorrection()} onCommit={() => void commitCorrection()} onClose={requestCloseCorrection} /> : null}
  </section>;
}

function Metric({ label, value, unknown = false }: { label: string; value?: number; unknown?: boolean }) { return <SurfaceCard padding="sm" tone="muted" elevation="flat"><Text size="xs" tone="secondary">{label}</Text><Text numeric weight="bold" className="mt-1">{unknown ? "Chưa có giá" : formatVND(value ?? 0)}</Text></SurfaceCard>; }

function AssetCard({ asset, position, trades, historyLoading, timezone, priceDraft, onPriceDraft, onSavePrice, onAddTrade, correctionDisabled, onCorrect, actionsDisabled, canDelete, onEdit, onEditUnitSource, onDelete }: { asset: PortfolioAsset; position?: PortfolioSummary["positions"][number]; trades?: PortfolioTrade[]; historyLoading: boolean; timezone: string; priceDraft: string; onPriceDraft: (value: string) => void; onSavePrice: () => void; onAddTrade: () => void; correctionDisabled: boolean; onCorrect: (trade: PortfolioTrade, operation: CorrectionOperation) => void; actionsDisabled: boolean; canDelete: boolean; onEdit: () => void; onEditUnitSource: () => void; onDelete: () => void }) {
  const automaticPrice = asset.price_mode === "automatic";
  const unitLabel = asset.unit_label?.trim() || "Chưa xác nhận";
  return <SurfaceCard radius="reference" padding="md">
    <div className="flex items-start justify-between gap-3"><div className="min-w-0 flex-1"><Text weight="bold" className="wrap-anywhere">{asset.symbol}</Text><Text size="sm" tone="secondary" className="wrap-anywhere">{asset.name}</Text></div><Text numeric size="sm" weight="semibold" className="shrink-0">{position?.quantity ?? "0"}</Text></div>
    <Text size="xs" tone="secondary" className="mt-1 wrap-anywhere">Đơn vị: {unitLabel} · {automaticPrice ? "Giá tự động" : "Giá thủ công"}{automaticPrice && asset.latest_price_source ? ` · ${asset.latest_price_source}` : ""}</Text>
    <div className="mt-2 flex flex-wrap gap-1">
      <BaseButton variant="ghost" size="sm" aria-label={`Ghi giao dịch ${asset.symbol}`} disabled={actionsDisabled} onClick={onAddTrade}>+ Giao dịch</BaseButton>
      <BaseButton variant="ghost" size="sm" aria-label={`Sửa tên và mã ${asset.symbol}`} disabled={actionsDisabled} onClick={onEdit}>Sửa tên và mã</BaseButton>
      <BaseButton variant="ghost" size="sm" aria-label={`Đơn vị và nguồn giá ${asset.symbol}`} disabled={actionsDisabled} onClick={onEditUnitSource}>Đơn vị và nguồn giá</BaseButton>
      {canDelete ? <BaseButton variant="ghost" size="sm" aria-label={`Xóa tài sản ${asset.symbol}`} disabled={actionsDisabled} onClick={onDelete}>Xóa tài sản</BaseButton> : null}
    </div>
    <div className="mt-3 grid grid-cols-2 gap-2">
      <Metric label="Giá hiện tại (mua vào)" value={asset.latest_price ?? undefined} unknown={asset.latest_price == null} />
      <Metric label="Bình quân" value={position?.average_cost ?? 0} />
      <Metric label="Giá vốn" value={position?.cost_basis ?? 0} />
      <Metric label="Giá trị" value={position?.market_value} unknown={position?.market_value == null} />
      <Metric label="Lãi/lỗ" value={position?.unrealized_pnl} unknown={position?.unrealized_pnl == null} />
    </div>
    {automaticPrice
      ? <div className="mt-3"><Text size="xs" tone="secondary" className="wrap-anywhere">Giá hiện tại do nguồn tự động cung cấp theo giá mua vào (cửa hàng mua lại). Đổi sang Giá thủ công trong “Đơn vị và nguồn giá” để tự nhập.</Text></div>
      : <div className="mt-3 flex items-end gap-2"><div className="min-w-0 flex-1"><AmountField compact label="Giá hiện tại (mua vào)" ariaLabel={`Giá hiện tại ${asset.symbol}`} value={priceDraft} onChange={onPriceDraft} placeholder="Để trống nếu chưa biết" /></div><BaseButton variant="secondary" size="sm" aria-label={`Cập nhật giá ${asset.symbol}`} onClick={onSavePrice}>Cập nhật</BaseButton></div>}
    <div className="mt-3 border-t border-line pt-3">
      <div className="flex items-center justify-between gap-2"><Text size="xs" tone="secondary" weight="semibold">Lịch sử giao dịch</Text>{trades ? <Text size="xs" tone="secondary">{trades.length} giao dịch</Text> : null}</div>
      {trades === undefined && historyLoading ? <Text size="xs" tone="secondary" className="mt-1">Đang tải lịch sử giao dịch...</Text>
        : !trades || trades.length === 0 ? <Text size="xs" tone="secondary" className="mt-1">Chưa có giao dịch.</Text>
        : <ul className="mt-2 space-y-2">{trades.map(trade => <li key={trade.id}><div className="flex items-start justify-between gap-3"><div><Text size="sm" weight="semibold">{trade.side === "buy" ? "Mua" : "Bán"} {trade.quantity}</Text><Text size="xs" tone="secondary" numeric>Đơn giá {formatVND(trade.unit_price)} · Phí {formatVND(trade.fee)}</Text></div><Text size="xs" tone="secondary" className="shrink-0">{formatTradeDate(trade.occurred_at, timezone)}</Text></div><div className="mt-1 flex flex-wrap gap-1"><BaseButton variant="ghost" size="sm" aria-label={`Sửa giao dịch ${trade.id}`} disabled={correctionDisabled} onClick={() => onCorrect(trade, "replace")}>Sửa giao dịch</BaseButton><BaseButton variant="ghost" size="sm" aria-label={`Hủy giao dịch ${trade.id}`} disabled={correctionDisabled} onClick={() => onCorrect(trade, "void")}>Hủy giao dịch</BaseButton></div></li>)}</ul>}
    </div>
  </SurfaceCard>;
}

function UnitSourceSheet({ asset, draft, catalog, catalogError, catalogBusy, error, busy, onChange, onReloadCatalog, onSave, onClose }: { asset: PortfolioAsset; draft: UnitSourceDraft; catalog: PortfolioCatalogConfig | null; catalogError: string; catalogBusy: boolean; error: string; busy: boolean; onChange: (patch: Partial<UnitSourceDraft>) => void; onReloadCatalog: () => void; onSave: () => void; onClose: () => void }) {
  const units = catalog ? catalog.asset_types.flatMap(type => type.units) : [];
  const knownUnit = units.some(unit => unit.code === draft.unit);
  const products = (catalog?.products ?? []).filter(product => isCompatibleMarketProduct(product, draft.unit));
  const productReady = draft.mode === "manual" || products.some(product => product.id === draft.productID);
  const draftReady = draft.unit.trim().length > 0 && productReady;
  return <BaseBottomSheet presentation="form" title="Đơn vị và nguồn giá" closeLabel="Hủy" closingDisabled={busy} onClose={onClose}
    footer={<div className="flex gap-2">
      <BaseButton className="flex-1" variant="secondary" size="lg" disabled={busy} onClick={onClose}>Hủy</BaseButton>
      <BaseButton className="flex-1" size="lg" disabled={busy || !draftReady} loading={busy} loadingLabel="Đang lưu..." onClick={onSave}>Lưu đơn vị / nguồn giá</BaseButton>
    </div>}>
    <div className="space-y-3">
      <StatusMessage variant="plain">Đơn vị và nguồn giá được lưu thành hai bước có kiểm tra phiên bản. Nếu bước sau lỗi, ứng dụng tải lại trạng thái thực tế thay vì cho rằng thao tác là nguyên tử.</StatusMessage>
      <SurfaceCard tone="form" padding="md">
        <Text weight="semibold" className="wrap-anywhere">{asset.symbol} · {asset.name}</Text>
        <div className="mt-3 space-y-3">
          <FormField label="Đơn vị">
            <BaseSelect aria-label="Đơn vị tài sản" value={draft.unit} disabled={busy} onChange={event => onChange({ unit: event.target.value })}>
              <option value="">Chọn đơn vị</option>
              {draft.unit && !knownUnit ? <option value={draft.unit}>{draft.unit} (hiện tại)</option> : null}
              {units.map(unit => <option key={unit.code} value={unit.code}>{unit.label}</option>)}
            </BaseSelect>
          </FormField>
          <FormField label="Nguồn giá">
            <BaseSelect aria-label="Nguồn giá" value={draft.mode} disabled={busy} onChange={event => onChange({ mode: event.target.value as UnitSourceMode })}>
              <option value="manual">Nhập thủ công</option>
              <option value="automatic">Giá tự động</option>
            </BaseSelect>
          </FormField>
          {draft.mode === "automatic" ? (
            products.length > 0 ? <FormField label="Nguồn giá tự động">
              <BaseSelect aria-label="Nguồn giá tự động" value={draft.productID} disabled={busy} onChange={event => onChange({ productID: event.target.value })}>
                <option value="">Chọn nguồn giá</option>
                {products.map(product => <option key={product.id} value={product.id}>{product.name} · {product.unit}{product.valuation_side === "buyback" ? " · Giá mua vào" : ""}</option>)}
              </BaseSelect>
            </FormField> : <StatusMessage variant="plain">Đơn vị này chưa có nguồn giá tự động; hãy chọn Nhập thủ công.</StatusMessage>
          ) : null}
        </div>
      </SurfaceCard>
      <BaseButton variant="ghost" size="sm" disabled={busy || catalogBusy} onClick={onReloadCatalog}>{catalogBusy ? "Đang tải danh mục..." : "Tải lại danh mục"}</BaseButton>
      {catalogBusy && !catalog ? <StatusMessage variant="plain">Đang tải danh mục loại tài sản...</StatusMessage> : null}
      {catalogError ? <StatusMessage tone="danger">{catalogError}</StatusMessage> : null}
      {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
    </div>
  </BaseBottomSheet>;
}

function AssetMetadataSheet({ draft, error, busy, onChange, onSave, onClose }: { draft: AssetMetadataDraft; error: string; busy: boolean; onChange: (patch: Partial<AssetMetadataDraft>) => void; onSave: () => void; onClose: () => void }) {
  const validation = validateAssetMetadata(draft.symbol, draft.name);
  const draftReady = typeof validation !== "string";
  return <BaseBottomSheet presentation="form" title="Sửa tài sản" closeLabel="Hủy" closingDisabled={busy} onClose={onClose}
    footer={<div className="flex gap-2">
      <BaseButton className="flex-1" variant="secondary" size="lg" disabled={busy} onClick={onClose}>Hủy</BaseButton>
      <BaseButton className="flex-1" size="lg" disabled={busy || !draftReady} loading={busy} loadingLabel="Đang lưu..." onClick={onSave}>Lưu tài sản</BaseButton>
    </div>}>
    <div className="space-y-3">
      <StatusMessage variant="plain">Chỉ đổi mã và tên hiển thị. Tài sản, vị thế và toàn bộ lịch sử giao dịch được giữ nguyên.</StatusMessage>
      <SurfaceCard tone="form" padding="md">
        <div className="space-y-3">
          <FormField label="Mã"><BaseTextInput aria-label="Mã tài sản" value={draft.symbol} disabled={busy} onChange={event => onChange({ symbol: event.target.value })} placeholder="VN30F" /></FormField>
          <FormField label="Tên"><BaseTextInput aria-label="Tên tài sản" value={draft.name} disabled={busy} onChange={event => onChange({ name: event.target.value })} placeholder="Quỹ chỉ số" /></FormField>
        </div>
      </SurfaceCard>
      {!draftReady ? <StatusMessage variant="plain" tone="danger">{validation}</StatusMessage> : null}
      {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
    </div>
  </BaseBottomSheet>;
}

function PortfolioDeleteConfirm({ asset, error, busy, onCancel, onConfirm }: { asset: PortfolioAsset; error: string; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return <BaseModal label="Xóa tài sản?" onClose={busy ? () => {} : onCancel}>
    <div className="space-y-3">
      <Text weight="semibold">Xóa tài sản?</Text>
      <Text size="sm" tone="secondary">Xóa {asset.symbol} · {asset.name} khỏi danh mục. Tài sản này chưa có giao dịch nên không có lịch sử bị ảnh hưởng. Không thể hoàn tác.</Text>
      {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      <div className="flex items-center justify-end gap-2">
        <BaseButton variant="ghost" disabled={busy} onClick={onCancel}>Hủy</BaseButton>
        <BaseButton variant="danger" aria-label="Xác nhận xóa tài sản" loading={busy} disabled={busy} onClick={onConfirm}>Xóa tài sản</BaseButton>
      </div>
    </div>
  </BaseModal>;
}

function CorrectionSheet({ draft, review, error, notice, busy, frozen, timezone, onChange, onPreview, onCommit, onClose }: { draft: CorrectionDraft; review: CorrectionReview | null; error: string; notice: string; busy: boolean; frozen: boolean; timezone: string; onChange: (patch: Partial<CorrectionDraft>) => void; onPreview: () => void; onCommit: () => void; onClose: () => void }) {
  const isReplace = draft.operation === "replace";
  const inputsDisabled = busy || frozen;
  const reasonReady = draft.reason.trim().length > 0;
  return <BaseBottomSheet presentation="form" title={isReplace ? "Sửa giao dịch" : "Hủy giao dịch"} closeLabel="Đóng" closingDisabled={busy || frozen} onClose={onClose}
    footer={<div className="flex gap-2">
      <BaseButton className="flex-1" variant="secondary" size="lg" disabled={inputsDisabled || !reasonReady} onClick={onPreview}>Xem thay đổi</BaseButton>
      <BaseButton className="flex-1" size="lg" disabled={!review || busy} loading={busy} loadingLabel="Đang xử lý..." onClick={onCommit}>Xác nhận sửa</BaseButton>
    </div>}>
    <div className="space-y-3">
      <StatusMessage variant="plain">Giao dịch gốc vẫn được giữ trong lịch sử kiểm toán. Bản {isReplace ? "sửa" : "hủy"} là một bản ghi bất biến và không tạo bút toán ví.</StatusMessage>
      <SurfaceCard tone="form" padding="md">
        <div className="flex items-start justify-between gap-3"><div><Text size="xs" tone="secondary">Giao dịch gốc</Text><Text weight="semibold">{draft.sourceTrade.side === "buy" ? "Mua" : "Bán"} {draft.sourceTrade.quantity}</Text><Text size="xs" tone="secondary" numeric>Đơn giá {formatVND(draft.sourceTrade.unit_price)} · Phí {formatVND(draft.sourceTrade.fee)}</Text></div><Text size="xs" tone="secondary" className="shrink-0">{formatTradeDate(draft.sourceTrade.occurred_at, timezone)}</Text></div>
        {isReplace ? <div className="mt-3 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <FormField label="Loại"><BaseSelect value={draft.side} disabled={inputsDisabled} onChange={event => onChange({ side: event.target.value as "buy" | "sell" })}><option value="buy">Mua</option><option value="sell">Bán</option></BaseSelect></FormField>
            <FormField label="Khối lượng"><BaseTextInput value={draft.quantity} disabled={inputsDisabled} inputMode="decimal" onChange={event => onChange({ quantity: event.target.value })} /></FormField>
            <FormField label="Giá đơn vị"><BaseTextInput value={draft.unitPrice} disabled={inputsDisabled} inputMode="numeric" onChange={event => onChange({ unitPrice: event.target.value })} /></FormField>
            <FormField label="Phí"><BaseTextInput value={draft.fee} disabled={inputsDisabled} inputMode="numeric" onChange={event => onChange({ fee: event.target.value })} /></FormField>
            <FormField label="Ngày"><BaseTextInput type="date" value={draft.occurredOn} disabled={inputsDisabled} onChange={event => onChange({ occurredOn: event.target.value })} /></FormField>
          </div>
          <FormField label="Ghi chú"><BaseTextInput variant="inline" value={draft.note} disabled={inputsDisabled} onChange={event => onChange({ note: event.target.value })} /></FormField>
        </div> : <div className="mt-3"><Text size="xs" tone="secondary">Hủy sẽ đảo toàn bộ ảnh hưởng của giao dịch này lên vị thế và tính lại lịch sử theo thứ tự.</Text></div>}
        <div className="mt-3">
          <FormField label="Lý do"><BaseTextArea aria-label="Lý do" value={draft.reason} disabled={inputsDisabled} onChange={event => onChange({ reason: event.target.value })} placeholder="Ví dụ: nhập sai giá đơn vị" /></FormField>
        </div>
      </SurfaceCard>
      {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
      {notice ? <StatusMessage>{notice}</StatusMessage> : null}
      {review ? <CorrectionReviewCard review={review} /> : <Text size="xs" tone="secondary">Chưa có thay đổi nào được xác nhận. Nhấn Xem thay đổi để xem vị thế trước/sau.</Text>}
    </div>
  </BaseBottomSheet>;
}

function CorrectionReviewCard({ review }: { review: CorrectionReview }) {
  const { before, after } = review.result;
  const quantityDelta = Number(after.quantity) - Number(before.quantity);
  const costDelta = after.cost_basis - before.cost_basis;
  const averageDelta = after.average_cost - before.average_cost;
  const realizedDelta = after.realized_pnl - before.realized_pnl;
  return <SurfaceCard tone="muted" padding="md">
    <Text weight="bold">Xem trước thay đổi</Text>
    <div className="mt-2 space-y-2">
      <ReviewDelta label="Khối lượng" before={before.quantity} after={after.quantity} delta={formatSignedQuantity(quantityDelta)} negative={quantityDelta < 0} />
      <ReviewDelta label="Giá vốn" before={formatVND(before.cost_basis)} after={formatVND(after.cost_basis)} delta={formatSignedVND(costDelta)} negative={costDelta < 0} />
      <ReviewDelta label="Giá bình quân" before={formatVND(before.average_cost)} after={formatVND(after.average_cost)} delta={formatSignedVND(averageDelta)} negative={averageDelta < 0} />
      <ReviewDelta label="Lãi/lỗ thực hiện" before={formatVND(before.realized_pnl)} after={formatVND(after.realized_pnl)} delta={formatSignedVND(realizedDelta)} negative={realizedDelta < 0} />
    </div>
    <Text size="xs" tone="secondary" className="mt-3">Phiên bản danh mục: {review.body.expected_asset_version} → {review.result.asset_version}</Text>
    <Text size="xs" tone="secondary" className="break-all">Giao dịch bị ảnh hưởng: {review.result.affected_trade_ids.length > 0 ? review.result.affected_trade_ids.join(", ") : "Không có"}</Text>
    <Text size="xs" tone="secondary">Bản sửa: {review.result.revision_id} · Không ghi sổ ví.</Text>
  </SurfaceCard>;
}

function ReviewDelta({ label, before, after, delta, negative }: { label: string; before: string; after: string; delta: string; negative: boolean }) {
  return <div className="flex items-start justify-between gap-2"><Text size="xs" tone="secondary">{label}</Text><div className="text-right"><Text size="sm" numeric>{before} → {after}</Text><Text size="xs" tone={negative ? "danger" : "action"} numeric>{delta}</Text></div></div>;
}
