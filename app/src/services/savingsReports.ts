import { apiRequest } from "./api";
import { getStoredToken } from "./auth";
import type { ReportTransactionPage } from "./monthlyReports";

export type SavingsMetrics = {
  opening_balance: number;
  closing_balance: number;
  deposits: number;
  withdrawals: number;
  adjustments: number;
  net_change: number;
  internal_transfers: number;
  initial_balance_added: number;
};

export type SavingsGoalItem = SavingsMetrics & {
  wallet_id: string;
  name: string;
  target_amount: number | null;
  target_date: string | null;
  remaining: number;
  progress_bps: number;
  reached: boolean;
  transaction_count: number;
};

export type SavingsGoals = SavingsMetrics & {
  items: SavingsGoalItem[];
};

export type SavingsSurplus = {
  scope: string;
  income: number;
  expense: number;
  net: number;
  savings_rate_bps: number | null;
  transaction_count: number;
};

export type SavingsReport = {
  month: string;
  timezone: string;
  as_of: string;
  goals: SavingsGoals;
  surplus: SavingsSurplus;
};

export function fetchSavingsReport(month: string, walletID?: string): Promise<SavingsReport> {
  const query = new URLSearchParams({ month });
  if (walletID) query.set("wallet_id", walletID);
  return apiRequest<SavingsReport>(`/api/v1/reports/savings?${query.toString()}`, {}, getStoredToken());
}

export function fetchSavingsReportTransactions(filters: {
  month: string;
  section: "goals" | "surplus";
  walletID?: string;
  kind?: string;
  limit?: number;
  offset?: number;
}): Promise<ReportTransactionPage> {
  const query = new URLSearchParams({ month: filters.month, section: filters.section });
  if (filters.walletID) query.set("wallet_id", filters.walletID);
  if (filters.kind) query.set("kind", filters.kind);
  if (filters.limit != null) query.set("limit", String(filters.limit));
  if (filters.offset != null) query.set("offset", String(filters.offset));
  return apiRequest<ReportTransactionPage>(`/api/v1/reports/savings/transactions?${query.toString()}`, {}, getStoredToken());
}
