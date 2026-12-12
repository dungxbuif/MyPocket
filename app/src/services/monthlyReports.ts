import { apiRequest } from "./api";
import { getStoredToken } from "./auth";
import type { Transaction } from "./transactions";

export type MonthlyReportTotals = {
  income: number;
  expense: number;
  net: number;
  transaction_count: number;
};

export type MonthlyReportSeriesPoint = {
  label: string;
  from: string;
  end_exclusive: string;
  income: number;
  expense: number;
  net: number;
  transaction_count: number;
};

export type MonthlyReportCategory = {
  category_id?: string;
  name: string;
  amount: number;
  transaction_count: number;
  share_bps: number;
  bucket: string;
  target_id: string;
};

export type MonthlyReport = {
  scope: { month: string; wallet_id?: string; granularity: string };
  timezone: string;
  currency: string;
  as_of: string;
  data_revision: number;
  snapshot_id: string;
  rule_version: string;
  totals: MonthlyReportTotals;
  series: MonthlyReportSeriesPoint[];
  categories: MonthlyReportCategory[];
  quality_flags: string[];
};

export type MonthlyReportFilters = {
  walletID?: string;
  granularity?: "day" | "week";
};

export type ReportTransactionPage = {
  items: Transaction[];
  total: number;
  limit: number;
  offset: number;
  month: string;
  timezone: string;
  as_of: string;
};

export type MonthlyReportDrilldownFilters = {
  month?: string;
  walletID?: string;
  categoryID?: string;
  kind?: "all" | "income" | "expense";
  snapshotID?: string;
  targetID?: string;
  limit?: number;
  offset?: number;
};

export function fetchMonthlyReport(month: string, filters: MonthlyReportFilters = {}): Promise<MonthlyReport> {
  const query = new URLSearchParams({ month });
  if (filters.walletID) query.set("wallet_id", filters.walletID);
  if (filters.granularity) query.set("granularity", filters.granularity);
  return apiRequest<MonthlyReport>(`/api/v1/reports/monthly?${query.toString()}`, {}, getStoredToken());
}

export function fetchMonthlyReportTransactions(filters: MonthlyReportDrilldownFilters): Promise<ReportTransactionPage> {
  const query = new URLSearchParams();
  if (filters.snapshotID && filters.targetID) {
    query.set("snapshot_id", filters.snapshotID);
    query.set("target_id", filters.targetID);
  } else {
    if (filters.month) query.set("month", filters.month);
    if (filters.walletID) query.set("wallet_id", filters.walletID);
    if (filters.categoryID) query.set("category_id", filters.categoryID);
    if (filters.kind) query.set("kind", filters.kind);
  }
  if (filters.limit != null) query.set("limit", String(filters.limit));
  if (filters.offset != null) query.set("offset", String(filters.offset));
  return apiRequest<ReportTransactionPage>(`/api/v1/reports/monthly/transactions?${query.toString()}`, {}, getStoredToken());
}
