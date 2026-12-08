import { apiRequest } from "./api";
import { getStoredToken } from "./auth";

export type PortfolioAsset = {
  id: string;
  owner_id: string;
  symbol: string;
  name: string;
  latest_price?: number;
  latest_price_at?: string;
  version: number;
};

export type PortfolioPosition = {
  asset_id: string;
  symbol?: string;
  name?: string;
  quantity: string;
  cost_basis: number;
  average_cost: number;
  realized_pnl: number;
  market_value?: number;
  unrealized_pnl?: number;
  latest_price?: number;
  latest_price_at?: string;
};

export type PortfolioTrade = {
  id: string;
  owner_id: string;
  asset_id: string;
  side: "buy" | "sell";
  quantity: string;
  unit_price: number;
  fee: number;
  occurred_at: string;
  note?: string;
};

export type PortfolioSummary = {
  assets: PortfolioAsset[];
  positions: PortfolioPosition[];
  trades: PortfolioTrade[];
  total_cost_basis: number;
  total_market_value?: number;
  total_unrealized_pnl?: number;
};

/** Metadata PATCH only changes identity fields; trades and history stay append-only. */
export type PortfolioAssetUpdate = {
  symbol?: string;
  name?: string;
};

export type PortfolioTradeCorrectionReplacement = {
  side: "buy" | "sell";
  quantity: string;
  unit_price: number;
  fee?: number;
  occurred_at?: string;
  note?: string;
};

/** Shared preview/commit body. The server scopes the idempotency receipt to this asset. */
export type PortfolioTradeCorrectionInput = {
  source_trade_id: string;
  expected_asset_version: number;
  operation: "replace" | "void";
  reason: string;
  replacement?: PortfolioTradeCorrectionReplacement;
};

export type PortfolioTradeCorrectionResult = {
  revision_id: string;
  asset_version: number;
  before: PortfolioPosition;
  after: PortfolioPosition;
  affected_trade_ids: string[];
};

export const fetchPortfolioSummary = () => apiRequest<PortfolioSummary>("/api/v1/portfolio/summary", {}, getStoredToken());
export const fetchPortfolioAssets = () => apiRequest<PortfolioAsset[]>("/api/v1/portfolio/assets", {}, getStoredToken());
export const createPortfolioAsset = (input: { symbol: string; name: string }) => apiRequest<PortfolioAsset>("/api/v1/portfolio/assets", { method: "POST", body: JSON.stringify(input) }, getStoredToken());
export const updatePortfolioPrice = (assetID: string, latestPrice: number | null) => apiRequest<PortfolioAsset>(`/api/v1/portfolio/assets/${encodeURIComponent(assetID)}/price`, { method: "PATCH", body: JSON.stringify({ latest_price: latestPrice }) }, getStoredToken());
/** Renames an asset in place. The server keeps the same id, version history and trades. */
export const updatePortfolioAsset = (assetID: string, input: PortfolioAssetUpdate) => apiRequest<PortfolioAsset>(`/api/v1/portfolio/assets/${encodeURIComponent(assetID)}`, { method: "PATCH", body: JSON.stringify(input) }, getStoredToken());
/** Deletes an unused asset. The API answers 409 once any trade exists and keeps that history. */
export const deletePortfolioAsset = (assetID: string) => apiRequest<null>(`/api/v1/portfolio/assets/${encodeURIComponent(assetID)}`, { method: "DELETE" }, getStoredToken());
export const createPortfolioTrade = (assetID: string, input: { side: "buy" | "sell"; quantity: string; unit_price: number; fee: number; occurred_at: string; note?: string }) => apiRequest<PortfolioTrade>(`/api/v1/portfolio/assets/${encodeURIComponent(assetID)}/trades`, { method: "POST", body: JSON.stringify(input) }, getStoredToken());
export const fetchPortfolioTrades = (assetID: string) => apiRequest<PortfolioTrade[]>(`/api/v1/portfolio/assets/${encodeURIComponent(assetID)}/trades`, {}, getStoredToken());

const portfolioTradeCorrectionsPath = (assetID: string) => `/api/v1/portfolio/assets/${encodeURIComponent(assetID)}/trade-corrections`;

/** Read-only projection; sends no Idempotency-Key because it never reserves a receipt. */
export const previewPortfolioTradeCorrection = (assetID: string, input: PortfolioTradeCorrectionInput) =>
  apiRequest<PortfolioTradeCorrectionResult>(`${portfolioTradeCorrectionsPath(assetID)}/preview`, { method: "POST", body: JSON.stringify(input) }, getStoredToken());

/**
 * Commits the reviewed correction with the caller's stable retry identity.
 * The key is never generated here, so retrying the same confirmation replays
 * the server receipt instead of appending a second revision.
 */
export const commitPortfolioTradeCorrection = (assetID: string, input: PortfolioTradeCorrectionInput, idempotencyKey: string) =>
  apiRequest<PortfolioTradeCorrectionResult>(portfolioTradeCorrectionsPath(assetID), { method: "POST", headers: { "Idempotency-Key": idempotencyKey }, body: JSON.stringify(input) }, getStoredToken());
