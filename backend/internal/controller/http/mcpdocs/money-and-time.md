# Money, dates and reports

- Every amount is an integer number of VND. `50k` means 50000; `1.2 triệu` means 1200000.
- Send date-times as RFC3339 with an offset. "Today" and "this month" follow the account timezone from `account.profile.get`.
- `included_in_reports=false` keeps a row out of income and expense reports. It still changes the wallet balance.
- Transfers and adjustments are not income or spending.
- In `transactions.list`, `from` is inclusive and `to` is exclusive.
