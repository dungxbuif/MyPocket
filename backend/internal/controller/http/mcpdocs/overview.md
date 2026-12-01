# MyPocket data model

- **Wallet**: `basic`, `goal` or `credit`. `current_balance` is derived: opening balance plus ledger rows.
- **Transaction**: a ledger row of type `income`, `expense` or `adjustment`. Ordinary rows need a category of the matching kind.
- **Transfer**: two linked rows sharing `transfer_id`. Create, edit and delete them only with `transactions.transfer.*`.
- **Adjustment**: records the difference between the real balance and the ledger. Immutable.
- **Credit wallet**: use `credit.entry.create`, `credit.payment.create` and `credit.statement`.
- **Goal wallet**: accepts only transfers in or out and interest income.
- **Debt** (`obligations.*`): a separate book of borrowed and lent money. It does not change wallet balances. A repayment is an ordinary transaction that you link to a debt.
- **Jar**: a monthly spending plan. Jars do not hold money.
- **Budget**: a spending limit over a date range.
- **Travel event**: ordinary transactions can be linked to a trip.

## Where to look

| Question | Tool |
| --- | --- |
| Balances | `wallets.list` |
| What happened | `transactions.list` with `from`, `to`, `wallet_id` |
| Monthly totals | `reports.monthly` (do not add rows up yourself) |
| Which category | `categories.list` |

See also `mypocket://guide/money-and-time`, `mypocket://guide/writes`, `mypocket://guide/errors`.
