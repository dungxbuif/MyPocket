# Travel Mode implementation plan

## Goal

Implement the approved Travel Mode slice as an event dimension, not a wallet
type. A user can create events, have multiple active events scoped to all wallets
or one owner wallet, link/unlink
ordinary transactions, and inspect event-linked rows without changing wallet
balances or report inclusion.

## Contract

- `travel_events` is owner-scoped and stores a name, optional context,
  optional date-only start/end, active state and nullable `wallet_id`; wallet
  ownership is validated together with the owner in repository writes.
- `POST /api/v1/travel/events` creates an event; `GET` lists owner events;
  `PATCH` edits metadata; `DELETE` removes the event and clears links without
  deleting transactions.
- `POST /api/v1/travel/events/:id/activate` activates the selected event
  without deactivating other events.
- Ordinary income/expense creation uses the explicit event when supplied, or
  the sole eligible active event when omitted. Zero or multiple matches leave
  the transaction unlinked. Transfer, adjustment, recurring and AI approval
  flows do not auto-attach an event.
- `PATCH /api/v1/transactions/:id/travel` links or clears one owner-scoped
  ordinary transaction. Credit rows and transfer pairs are rejected.

## Verification

- Handler tests cover owner scope, multiple active events, malformed dates,
  link/unlink validation, and automatic attachment only on ordinary creates.
- PostgreSQL tests cover event deletion clearing links and atomic activation.
- Frontend design/type/build checks cover the Account Travel Mode panel and
  shared base controls.
- Public API, migration ledger, page contract, and release notes are updated
  with remaining browser/UAT gates called out explicitly.
