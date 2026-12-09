import { isMonthKey } from "./monthJarLogic.ts";

// The Reports route owns the requested month in `?month=YYYY-MM`. Absent,
// malformed and future values resolve to the account-local current month, so an
// invalid deep link never becomes a report request.
export function reportMonthFromSearch(searchStr: string): string | undefined {
  const value = new URLSearchParams(searchStr).get("month")?.trim();
  return value ? value : undefined;
}

export function resolveReportMonth(requested: string | undefined, currentMonth: string): string {
  if (!isMonthKey(currentMonth)) throw new Error("Invalid current report month.");
  if (!isMonthKey(requested) || requested > currentMonth) return currentMonth;
  return requested;
}

export function reportMonthLabel(value: string): string {
  if (!isMonthKey(value)) throw new Error("Invalid calendar month.");
  return `Tháng ${value.slice(5)}/${value.slice(0, 4)}`;
}
