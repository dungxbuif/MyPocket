import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BaseButton } from "../atoms/BaseButton";
import { BaseSelect, BaseTextInput, FormField } from "../atoms/FormField";
import { SectionTitle } from "../atoms/SectionTitle";
import { StatusMessage } from "../atoms/StatusMessage";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { formatVND } from "../utils/format";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { dateKeyAt } from "../../services/accountTime";
import { createPortfolioAsset, createPortfolioTrade, fetchPortfolioSummary, fetchPortfolioTrades, type PortfolioAsset, type PortfolioSummary, type PortfolioTrade, updatePortfolioPrice } from "../../services/portfolio";

const today = new Date().toISOString().slice(0, 10);

function formatTradeDate(value: string, timezone: string) {
  const dateKey = dateKeyAt(value, timezone);
  if (!dateKey) return value;
  const [year, month, day] = dateKey.split("-");
  return `${day}/${month}/${year}`;
}

export function PortfolioPanel({ ownerID, refreshKey = 0 }: { ownerID: string; refreshKey?: number }) {
  const timezone = useAccountTimezone();
  const [summary, setSummary] = useState<PortfolioSummary | null>(null);
  const [tradesByAsset, setTradesByAsset] = useState<Record<string, PortfolioTrade[]>>({});
  const [historyLoading, setHistoryLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [assetForm, setAssetForm] = useState({ symbol: "", name: "" });
  const [tradeForm, setTradeForm] = useState({ assetID: "", side: "buy" as "buy" | "sell", quantity: "", unitPrice: "", fee: "0", occurredAt: today });
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  // Synchronous write lock shared by create/trade/price. `saving` only lands
  // after a React render, so two clicks in the same tick could otherwise send
  // duplicate trades. Each write owns a sequence id, so a late write from a
  // previous owner cannot clear the lock of the current owner.
  const writeSequenceRef = useRef(0);
  const activeWriteRef = useRef<number | null>(null);

  // Generation guard mirroring RecurringPanel's native loadGeneration contract:
  // a response from an abandoned load (owner switch, refresh, logout) never
  // paints, and a failed reload drops the previously painted summary instead
  // of exposing the previous owner's assets inside the error state.
  const generationRef = useRef(0);
  const ownerEpochRef = useRef(0);
  const ownerRef = useRef(ownerID);

  useEffect(() => () => { ++ownerEpochRef.current; }, [ownerID]);

  const load = useCallback(async () => {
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
      if (stale()) return;
      // Drop the previous owner's summary and history instead of showing them
      // around an error banner.
      setSummary(null);
      setTradesByAsset({});
      setHistoryLoading(false);
      setError(nextError instanceof Error ? nextError.message : "Không thể tải danh mục đầu tư.");
      setLoading(false);
      return;
    }
    if (stale()) return;
    setSummary(nextSummary);
    setLoading(false);
    setHistoryLoading(true);
    // Per-asset history comes from its own owner-scoped route; the summary
    // repository does not populate `trades`. Late responses are discarded by
    // the same generation/owner guard before any row is painted.
    const historyResults = await Promise.allSettled(nextSummary.assets.map(asset => fetchPortfolioTrades(asset.id)));
    if (stale()) return;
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
      setAssetForm({ symbol: "", name: "" });
      setTradeForm({ assetID: "", side: "buy", quantity: "", unitPrice: "", fee: "0", occurredAt: today });
      setPriceDrafts({});
      // Release the current owner's write lock without letting a late write
      // from the previous owner clear the next owner's lock (sequence ids).
      activeWriteRef.current = null;
      setSaving(false);
    }
    void load();
    return () => { ++generationRef.current; };
  }, [ownerID, refreshKey, load]);

  const assets = summary?.assets ?? [];
  const selectedAsset = useMemo(() => assets.find(asset => asset.id === tradeForm.assetID), [assets, tradeForm.assetID]);

  const beginWrite = () => {
    if (activeWriteRef.current !== null) return null;
    const writeID = ++writeSequenceRef.current;
    activeWriteRef.current = writeID;
    return writeID;
  };
  const endWrite = (writeID: number) => {
    if (activeWriteRef.current === writeID) activeWriteRef.current = null;
  };

  const addAsset = async () => {
    if (activeWriteRef.current !== null || !assetForm.symbol.trim() || !assetForm.name.trim()) return;
    const writeID = beginWrite();
    if (writeID === null) return;
    const ownerEpoch = ownerEpochRef.current;
    try {
      setSaving(true);
      const created = await createPortfolioAsset({ symbol: assetForm.symbol.trim(), name: assetForm.name.trim() });
      if (ownerEpochRef.current !== ownerEpoch) return;
      setAssetForm({ symbol: "", name: "" });
      setTradeForm(form => ({ ...form, assetID: form.assetID || created.id }));
      await load();
    } catch (nextError) {
      if (ownerEpochRef.current !== ownerEpoch) return;
      setError(nextError instanceof Error ? nextError.message : "Không thể thêm tài sản.");
    } finally {
      endWrite(writeID);
      if (ownerEpochRef.current === ownerEpoch) setSaving(false);
    }
  };

  const addTrade = async () => {
    if (activeWriteRef.current !== null || !tradeForm.assetID || !tradeForm.quantity || !tradeForm.unitPrice || !tradeForm.occurredAt) return;
    const unitPrice = Number(tradeForm.unitPrice);
    const fee = Number(tradeForm.fee || 0);
    if (!Number.isSafeInteger(unitPrice) || unitPrice < 0 || !Number.isSafeInteger(fee) || fee < 0) {
      setError("Giá và phí phải là số nguyên VND không âm.");
      return;
    }
    // Lock before the request starts so repeated clicks in the same tick
    // cannot submit the same trade twice.
    const writeID = beginWrite();
    if (writeID === null) return;
    const ownerEpoch = ownerEpochRef.current;
    try {
      setSaving(true);
      await createPortfolioTrade(tradeForm.assetID, { side: tradeForm.side, quantity: tradeForm.quantity.trim(), unit_price: unitPrice, fee, occurred_at: new Date(`${tradeForm.occurredAt}T12:00:00`).toISOString() });
      if (ownerEpochRef.current !== ownerEpoch) return;
      setTradeForm(form => ({ ...form, quantity: "", unitPrice: "", fee: "0" }));
      // Reload both the summary and every per-asset history so the painted
      // position and the chronological trade list reflect the server.
      await load();
    } catch (nextError) {
      if (ownerEpochRef.current !== ownerEpoch) return;
      setError(nextError instanceof Error ? nextError.message : "Không thể lưu giao dịch danh mục.");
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

  if (loading && !summary) return <StatusMessage>Đang tải danh mục đầu tư...</StatusMessage>;
  if (!summary) return <div className="space-y-3"><StatusMessage tone="danger">{error || "Không thể tải danh mục đầu tư."}</StatusMessage><BaseButton variant="ghost" onClick={() => void load()}>Thử lại</BaseButton></div>;

  return <section className="space-y-3">
    <header className="grid grid-cols-[1fr_auto] items-center"><div><Text as="h1" size="lg" weight="bold">Danh mục đầu tư</Text><Text size="sm" tone="secondary">Theo dõi mua bán độc lập với số dư ví</Text></div><BaseButton variant="chip" size="sm" onClick={() => void load()}>Làm mới</BaseButton></header>
    {error ? <StatusMessage tone="danger">{error}</StatusMessage> : null}
    <SurfaceCard padding="md"><SectionTitle title="Tổng danh mục" /><div className="mt-3 grid grid-cols-2 gap-2"><Metric label="Giá vốn" value={summary.total_cost_basis} /><Metric label="Giá trị hiện tại" value={summary.total_market_value} unknown={summary.total_market_value == null} /><Metric label="Lãi/lỗ chưa thực hiện" value={summary.total_unrealized_pnl} unknown={summary.total_unrealized_pnl == null} /></div></SurfaceCard>
    <SurfaceCard padding="md"><SectionTitle title="Thêm tài sản" /><div className="mt-3 grid gap-3 sm:grid-cols-2"><FormField label="Mã"><BaseTextInput value={assetForm.symbol} onChange={event => setAssetForm({ ...assetForm, symbol: event.target.value })} placeholder="VN30F" /></FormField><FormField label="Tên"><BaseTextInput value={assetForm.name} onChange={event => setAssetForm({ ...assetForm, name: event.target.value })} placeholder="Quỹ chỉ số" /></FormField></div><BaseButton className="mt-3 w-full" disabled={saving || !assetForm.symbol.trim() || !assetForm.name.trim()} loading={saving} onClick={() => void addAsset()}>Thêm tài sản</BaseButton></SurfaceCard>
    <SurfaceCard padding="md"><SectionTitle title="Ghi giao dịch" /><div className="mt-3 space-y-3"><FormField label="Tài sản"><BaseSelect value={tradeForm.assetID} onChange={event => setTradeForm({ ...tradeForm, assetID: event.target.value })}><option value="">Chọn tài sản</option>{assets.map(asset => <option key={asset.id} value={asset.id}>{asset.symbol} · {asset.name}</option>)}</BaseSelect></FormField><div className="grid grid-cols-2 gap-3"><FormField label="Loại"><BaseSelect value={tradeForm.side} onChange={event => setTradeForm({ ...tradeForm, side: event.target.value as "buy" | "sell" })}><option value="buy">Mua</option><option value="sell">Bán</option></BaseSelect></FormField><FormField label="Khối lượng"><BaseTextInput value={tradeForm.quantity} onChange={event => setTradeForm({ ...tradeForm, quantity: event.target.value })} inputMode="decimal" placeholder="1.5" /></FormField><FormField label="Giá đơn vị"><BaseTextInput value={tradeForm.unitPrice} onChange={event => setTradeForm({ ...tradeForm, unitPrice: event.target.value })} inputMode="numeric" placeholder="100000" /></FormField><FormField label="Phí"><BaseTextInput value={tradeForm.fee} onChange={event => setTradeForm({ ...tradeForm, fee: event.target.value })} inputMode="numeric" /></FormField><FormField label="Ngày"><BaseTextInput type="date" value={tradeForm.occurredAt} onChange={event => setTradeForm({ ...tradeForm, occurredAt: event.target.value })} /></FormField></div><BaseButton className="w-full" disabled={saving || !selectedAsset || !tradeForm.quantity || !tradeForm.unitPrice} loading={saving} onClick={() => void addTrade()}>Lưu giao dịch</BaseButton></div></SurfaceCard>
    {assets.length === 0 ? <StatusMessage variant="plain">Chưa có tài sản. Thêm tài sản để bắt đầu ghi lịch sử mua bán.</StatusMessage> : <div className="space-y-3">{assets.map(asset => <AssetCard key={asset.id} asset={asset} position={summary.positions.find(position => position.asset_id === asset.id)} trades={tradesByAsset[asset.id]} historyLoading={historyLoading} timezone={timezone} priceDraft={priceDrafts[asset.id] ?? (asset.latest_price != null ? String(asset.latest_price) : "")} onPriceDraft={value => setPriceDrafts(current => ({ ...current, [asset.id]: value }))} onSavePrice={() => void savePrice(asset)} />)}</div>}
  </section>;
}

function Metric({ label, value, unknown = false }: { label: string; value?: number; unknown?: boolean }) { return <SurfaceCard padding="sm" tone="muted" elevation="flat"><Text size="xs" tone="secondary">{label}</Text><Text numeric weight="bold" className="mt-1">{unknown ? "Chưa có giá" : formatVND(value ?? 0)}</Text></SurfaceCard>; }

function AssetCard({ asset, position, trades, historyLoading, timezone, priceDraft, onPriceDraft, onSavePrice }: { asset: PortfolioAsset; position?: PortfolioSummary["positions"][number]; trades?: PortfolioTrade[]; historyLoading: boolean; timezone: string; priceDraft: string; onPriceDraft: (value: string) => void; onSavePrice: () => void }) {
  return <SurfaceCard padding="md">
    <div className="flex items-start justify-between gap-3"><div><Text weight="bold">{asset.symbol}</Text><Text size="sm" tone="secondary">{asset.name}</Text></div><Text numeric size="sm" weight="semibold">{position?.quantity ?? "0"}</Text></div>
    <div className="mt-3 grid grid-cols-2 gap-2"><Metric label="Giá vốn" value={position?.cost_basis ?? 0} /><Metric label="Bình quân" value={position?.average_cost ?? 0} /><Metric label="Giá trị" value={position?.market_value} unknown={position?.market_value == null} /><Metric label="Lãi/lỗ" value={position?.unrealized_pnl} unknown={position?.unrealized_pnl == null} /></div>
    <div className="mt-3 flex items-end gap-2"><FormField label="Giá hiện tại"><BaseTextInput value={priceDraft} onChange={event => onPriceDraft(event.target.value)} inputMode="numeric" placeholder="Để trống nếu chưa biết" /></FormField><BaseButton variant="secondary" size="sm" onClick={onSavePrice}>Cập nhật</BaseButton></div>
    <div className="mt-3 border-t border-line pt-3">
      <div className="flex items-center justify-between gap-2"><Text size="xs" tone="secondary" weight="semibold">Lịch sử giao dịch</Text>{trades ? <Text size="xs" tone="secondary">{trades.length} giao dịch</Text> : null}</div>
      {trades === undefined && historyLoading ? <Text size="xs" tone="secondary" className="mt-1">Đang tải lịch sử giao dịch...</Text>
        : !trades || trades.length === 0 ? <Text size="xs" tone="secondary" className="mt-1">Chưa có giao dịch.</Text>
        : <ul className="mt-2 space-y-2">{trades.map(trade => <li key={trade.id} className="flex items-start justify-between gap-3"><div><Text size="sm" weight="semibold">{trade.side === "buy" ? "Mua" : "Bán"} {trade.quantity}</Text><Text size="xs" tone="secondary" numeric>Đơn giá {formatVND(trade.unit_price)} · Phí {formatVND(trade.fee)}</Text></div><Text size="xs" tone="secondary" className="shrink-0">{formatTradeDate(trade.occurred_at, timezone)}</Text></li>)}</ul>}
    </div>
  </SurfaceCard>;
}
