import { apiRequest } from "./api";
import { getStoredToken } from "./auth";

export type PortfolioAsset = {
  id: string;
  owner_id: string;
  symbol: string;
  name: string;
  unit_label?: string | null;
  unit_confirmed?: boolean;
  price_mode?: "manual" | "automatic" | string;
  market_product_id?: string | null;
  latest_price_source?: string | null;
  latest_price?: number;
  latest_price_at?: string;
  version: number;
};

export type PortfolioPosition = {
  asset_id: string;
  symbol?: string;
  name?: string;
  unit_label?: string | null;
  price_mode?: string;
  price_source?: string | null;
  price_as_of?: string;
  price_status?: string;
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

/**
 * Catalog-first asset creation. `unit_label` must be one of the units returned
 * by `/api/v1/portfolio/catalog-config`; the server rejects free-text units.
 * Manual pricing is the default, so no product identity is sent.
 */
export type PortfolioAssetCreateInput = {
  symbol: string;
  name: string;
  unit_label: string;
};

/** Backend-owned unit taxonomy. Clients never invent a free-text unit label. */
export type PortfolioCatalogUnit = {
  code: string;
  label: string;
  automatic_pricing: boolean;
};

export type PortfolioCatalogAssetType = {
  code: string;
  name: string;
  units: PortfolioCatalogUnit[];
};

/** One exact provider/external product identity; display names are not identity. */
export type PortfolioMarketProduct = {
  id: string;
  provider_key: string;
  external_product_id: string;
  name: string;
  kind: string;
  unit: string;
  currency: string;
  valuation_side: string;
  enabled: boolean;
  created_at?: string;
  updated_at?: string;
};

export type PortfolioCatalogConfig = {
  asset_types: PortfolioCatalogAssetType[];
  products: PortfolioMarketProduct[];
};

/** Unit confirmation is an interpretation update; it never converts trades. */
export type PortfolioAssetUnitUpdate = {
  expected_version: number;
  unit_label: string;
};

/**
 * A manual source carries no product identity; an automatic source must name
 * one exact catalog product. The server rejects the mixed shapes.
 */
export type PortfolioPriceSourceUpdate =
  | { expected_version: number; price_mode: "manual" }
  | { expected_version: number; price_mode: "automatic"; product_id: string };

/**
 * Opt-in wallet settlement for a newly created trade. The backend creates the
 * principal row (expense for a buy, income for a sell) and, only when `fee > 0`,
 * a separate expense fee row in the same transaction as the trade. `fee_category_id`
 * must be omitted when the fee is zero.
 */
export type PortfolioTradeSettlementInput = {
  wallet_id: string;
  principal_category_id: string;
  principal_included_in_reports: boolean;
  fee_category_id?: string;
  fee_included_in_reports: boolean;
};

/** Exact `POST /portfolio/assets/{id}/trades` body. Omitting `settlement` keeps
 * the trade portfolio-only and never touches a wallet balance. */
export type PortfolioTradeInput = {
  side: "buy" | "sell";
  quantity: string;
  unit_price: number;
  fee: number;
  occurred_at: string;
  note?: string;
  settlement?: PortfolioTradeSettlementInput;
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
/** Enabled gold units and only the backend-configured exact products. */
export const fetchPortfolioCatalogConfig = () => apiRequest<PortfolioCatalogConfig>("/api/v1/portfolio/catalog-config", {}, getStoredToken());
/**
 * Creates a catalog-first asset. The caller owns the stable `Idempotency-Key`
 * and must reuse it with the exact same canonical body when a previous attempt
 * ended without a definitive response; the service never generates or retries.
 */
export const createPortfolioAsset = (input: PortfolioAssetCreateInput, idempotencyKey?: string) =>
  apiRequest<PortfolioAsset>("/api/v1/portfolio/assets", { method: "POST", ...(idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : {}), body: JSON.stringify(input) }, getStoredToken());
export const updatePortfolioPrice = (assetID: string, latestPrice: number | null) => apiRequest<PortfolioAsset>(`/api/v1/portfolio/assets/${encodeURIComponent(assetID)}/price`, { method: "PATCH", body: JSON.stringify({ latest_price: latestPrice }) }, getStoredToken());
/** Renames an asset in place. The server keeps the same id, version history and trades. */
export const updatePortfolioAsset = (assetID: string, input: PortfolioAssetUpdate) => apiRequest<PortfolioAsset>(`/api/v1/portfolio/assets/${encodeURIComponent(assetID)}`, { method: "PATCH", body: JSON.stringify(input) }, getStoredToken());
/** Confirms the unit label and returns the asset with its next version. */
export const updatePortfolioAssetUnit = (assetID: string, input: PortfolioAssetUnitUpdate) => apiRequest<PortfolioAsset>(`/api/v1/portfolio/assets/${encodeURIComponent(assetID)}/unit`, { method: "PATCH", body: JSON.stringify(input) }, getStoredToken());
/** Binds/unlinks the exact configured price product and returns the next asset version. */
export const updatePortfolioPriceSource = (assetID: string, input: PortfolioPriceSourceUpdate) => apiRequest<PortfolioAsset>(`/api/v1/portfolio/assets/${encodeURIComponent(assetID)}/price-source`, { method: "PATCH", body: JSON.stringify(input) }, getStoredToken());
/** Deletes an unused asset. The API answers 409 once any trade exists and keeps that history. */
export const deletePortfolioAsset = (assetID: string) => apiRequest<null>(`/api/v1/portfolio/assets/${encodeURIComponent(assetID)}`, { method: "DELETE" }, getStoredToken());
/**
 * Creates a trade. When the caller opts into wallet settlement the exact
 * backend `settlement` object is sent inside the body. The caller owns the
 * stable `Idempotency-Key` and must reuse it with the exact same canonical body
 * (including settlement) when a previous attempt ended without a definitive
 * response; the service never generates or retries.
 */
export const createPortfolioTrade = (assetID: string, input: PortfolioTradeInput, idempotencyKey?: string) =>
  apiRequest<PortfolioTrade>(`/api/v1/portfolio/assets/${encodeURIComponent(assetID)}/trades`, { method: "POST", ...(idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : {}), body: JSON.stringify(input) }, getStoredToken());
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
