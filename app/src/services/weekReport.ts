import { dateKeyAt, todayDateKey, weekDateRange } from "./accountTime";
import { isReportableTransaction } from "./transactionLogic";

export type WeekReportRow = {
  type: string;
  amount: number;
  occurred_at: string;
  included_in_reports: boolean;
  transfer_id?: string | null;
  credit_payment_id?: string | null;
};

export type WeekReportTotals = { income: number; expense: number };

export function buildWeekReportTotals(
  transactions: WeekReportRow[],
  timezone: string,
  now = new Date(),
): WeekReportTotals {
  const today = todayDateKey(timezone, now);
  const range = weekDateRange(today, 0);
  return transactions.reduce<WeekReportTotals>((totals, transaction) => {
    if (!isReportableTransaction(transaction)) return totals;
    const day = dateKeyAt(transaction.occurred_at, timezone);
    if (!day || day < range.start || day > range.end) return totals;
    totals[transaction.type as "income" | "expense"] += transaction.amount;
    return totals;
  }, { income: 0, expense: 0 });
}
