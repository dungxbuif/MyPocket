import { apiRequest } from "./api";
import { getStoredToken } from "./auth";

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

export function fetchMonthlyReport(month: string, filters: MonthlyReportFilters = {}): Promise<MonthlyReport> {
  const query = new URLSearchParams({ month });
  if (filters.walletID) query.set("wallet_id", filters.walletID);
  if (filters.granularity) query.set("granularity", filters.granularity);
  return apiRequest<MonthlyReport>(`/api/v1/reports/monthly?${query.toString()}`, {}, getStoredToken());
}
