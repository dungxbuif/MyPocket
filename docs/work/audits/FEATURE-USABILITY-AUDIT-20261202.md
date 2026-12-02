---
artifact_type: audit
id: FEATURE-USABILITY-AUDIT-20261202
status: complete
owner: ai
date: 2026-12-02
---

# Feature audit — every feature and every screen it touches

Method: six read-only code audits, one per group of features, each tracing the server, MCP tools and every
app screen, picker, row, card and offline path that touches the feature. Findings marked **verified** were
re-read by the coordinator. Everything else was read in code by an auditor and **not run**.

An earlier pass opened every menu entry and tab on the simulator against a seeded local backend. It found
nothing unreachable or crashing; the problems below are inside and between screens.

**Not checked:** runtime behaviour, production data, provider setup (AI, OCR, APNs), the real iPhone, and
whether claims marked "unverified" hold.

## Ranked problems (owner impact)

| ID | Problem | Evidence |
| --- | --- | --- |
| A01 | **FIXED 2026-12-02 (migration 000060, WALLET_NOT_EMPTY 409, app message; not yet released).** Deleting a wallet deletes all its transactions.** The foreign key is `ON DELETE CASCADE`, the repository has no guard, and the dialog says transactions "may prevent deleting". The partner leg of a transfer stays behind. | verified: `migrations/000001_stage_v1.up.sql:126-130`, `wallet_postgres.go:164`, `WalletsView.swift:264` |
| A02 | FIXED 2026-12-02 (confirmation card; not released). Assistant proposals to create, edit or delete a transaction, to transfer money, or to change a category have **no card and no confirm button**; the owner sees raw JSON. Eight server tools produce them. | verified: `AssistantViews.swift:1607-1620`, `ai_advisor_parts.go:123-139` |
| A03 | **No page for one trip**: no ledger, no total, no filter. Delete gives no count. | audit + simulator |
| A04 | PARTLY FIXED 2026-12-02 (direct repayment, unlink, archived list, history; not released). Still open: debts in overview, reports, assistant and bank import; due date still required. **Debts**: no direct repayment, no unlink, no settled view, no history, invisible to reports and the assistant. | audit |
| A05 | FIXED 2026-12-02 (entry from the monthly report; not released). **Savings report unreachable** (only entry is the never-opened `ReportsView`); `reports.insider` is dead for the same reason. | verified: `SecondaryFeatureViews.swift:524` |
| A06 | FIXED 2026-12-02 (offline cold start keeps the session; not released). **Cold start offline with an expired access token logs the owner out.** Any refresh error clears the session. | verified: `AuthViewModel.swift:140-154` |
| A07 | SKIPPED by owner decision 2026-12-02. **No Google sign-in in the app**; Google-only owners cannot log in or enrol Face ID. | audit |
| A08 | PARTLY FIXED 2026-12-02 (delete credit entries/payments; not released). Still open: credit cards in recurring, bank import, transfers; no edit in place. **Credit entries and payments cannot be edited or deleted**; the detail screen promises a fix that does not exist. Credit cards are shut out of recurring, bank import and transfers. | audit |
| A09 | SKIPPED by owner decision 2026-12-02: automatic bank-notification import cannot be done. **Bank notification import is review-only and cannot be set up automatic**: mode fixed to review, mapping endpoints never called, no setup guide, no notification for a pending import. | audit |
| A10 | STILL OPEN (trips were made offline by a separate session; other features need their own outbox kinds). **Offline covers only transactions, transfers, adjustments and trip links.** Everything else needs the network; six screens use an in-memory write that is lost if the app is killed. Sync status shows only on the Ledger and wallet detail. | audit |
| A11 | PARTLY FIXED 2026-12-02 (Cài đặt: daily reminder, CSV export; not released). Still open: number/date format, week and month start, PIN. No Settings screen (number and date format, week and month start, PIN, daily reminder, CSV export). | audit, parity P18 |
| A12 | FIXED 2026-12-02 (search fields, type and category filters; not released). Ledger still loads everything without paging. Search covers category name and note only, on loaded rows; not With, place, amount, wallets. Ledger has no category, type or jar filter and loads everything without paging. | audit |
| A13 | PARTLY FIXED 2026-12-02 ("Sao chép"; not released). Attachments still missing. No attachments on ledger rows (no viewer, no attach); no "Sao chép". | audit |
| A14 | CHANGED 2026-12-02: adjustments can be deleted; the report switch was not added because adjustments are never report income/expense by the canonical rule. Balance adjustments are permanent and have no "exclude from report" switch. | audit |
| A15 | PARTLY FIXED 2026-12-02 (failure reasons, push tap; not released). Report analysis and push failures are not explained (missing provider, worker, APNs); tapping a push does nothing. | audit |
| A16 | FIXED 2026-12-02 (not released). "Xem báo cáo" from the ledger and wallet drops the wallet and period filter. | audit |
| A17 | PARTLY FIXED 2026-12-02 (visible price source, plain status; not released). Automatic gold pricing is hard to find and fragile; non-gold assets are manual only; price status shown raw. | audit |
| A18 | PARTLY FIXED 2026-12-02 (revoke confirmation); MCP URL/setup text still missing. API keys: revoke has no confirmation; no MCP URL or setup text in the app. | audit |

## Per feature, every touchpoint

Status: OK, PARTIAL, MISSING, DEAD. "Online only" means the write needs the network.

### Wallets, credit, transfers, adjustment
| Touchpoint | Status | Gap |
| --- | --- | --- |
| Wallet list and editor | PARTIAL | Online only; type and opening balance fixed after creation; raw `basic`/`goal` shown; no sort |
| Wallet delete | **PARTIAL, destructive** | A01 |
| Wallet detail | PARTIAL | Credit branch likely dead; no transfer or adjust action here; related transfer leg not tappable |
| Archive, members, currency | MISSING | P16 |
| Pickers | OK | Credit wallets excluded from transaction, recurring, budget, bank import, portfolio settlement and transfers |
| Credit book | PARTIAL | A08; no date filter or search; payment amount not prefilled; online only |
| Transfers | OK / PARTIAL | Wallets locked when editing; bulk delete excludes them |
| Adjustment | PARTIAL | A14; menu only in the Ledger tab |

### Transactions, categories, jars, months, budgets, recurring
| Touchpoint | Status | Gap |
| --- | --- | --- |
| Editor, detail | OK | Details block hidden when the capability cache lacks `transaction_details_v1`, with no explanation |
| Ledger, search | PARTIAL | A12 |
| Duplicate, attachments, events | MISSING | A13, P10 |
| Bulk delete | PARTIAL | Online only; transfers, adjustments, credit rows excluded |
| Reminder | PARTIAL | Rescheduled only when the Ledger tab loads; at most 60 |
| Categories | OK | Online only; inactive ones unusable for new rows; label "Danh mục" versus "Nhóm" |
| Jars, months | OK | Online only; ledger cannot filter by jar |
| Budgets and series | OK / PARTIAL | A period managed by a stopped series has no action; no Overview card |
| Recurring | PARTIAL | No jar, With, place, reminder, report flag or trip; online only |
| AI entry and bank import rows | PARTIAL | Cannot carry With, place or reminder |

### Trips and events
| Touchpoint | Status | Gap |
| --- | --- | --- |
| Server and migrations | PARTIAL | Several trips may be active; no version, icon, completion or aggregates; update and delete not versioned |
| Auto-link | OK | Rule lives in two places (`transaction_postgres.go`, `transaction_handler.go`); other writers never link and say nothing |
| App `TravelView` | IMPROVED 2026-12-02 (migration 000061, not yet released): totals and count per trip, "Đã hoàn tất" group and action, tappable trip detail with day-grouped ledger. Still open: icon picker, trip picker "Thêm sự kiện" row, travel-mode switch, offline CRUD |
| Editor, detail | PARTIAL | New transactions have no trip picker; detail has no trip card and no reason for a hidden picker |
| Ledger, search, overview, recurring, AI, bank import | MISSING | `travelEventID` read nowhere |
| Reports | PARTIAL | Month-scoped trip totals that skip excluded rows; rows not tappable |
| MCP, advisor text, capabilities | PARTIAL | No tools for a trip ledger or completion; handbook text must change; no `events_v1` flag |
| Forgotten by the S2 design | — | Active versus completed flag; wallet-scoped trips; two different "totals"; no trip filter on `GET /transactions`; tolerant decoding in the app model and cache; delete count and versions; default trip cleared on delete; edit path for trips; many tests to update |

### Debts and portfolio
| Touchpoint | Status | Gap |
| --- | --- | --- |
| Debt server, MCP | PARTIAL | No unlink, delete, settled list or history |
| Debt screen | PARTIAL | A04; due date required and no reminder; direction change after repayment unexplained |
| Debt in overview, reports, assistant, bank import | MISSING | — |
| Portfolio server, worker, MCP | OK | Gold only; one quote per product, no history |
| Holdings and detail | OK | No portfolio in overview or reports |
| Add asset | PARTIAL | Always manual; unit then source set in two non-atomic calls |
| Trades, settlement, correction | OK | Trade note always empty; effect of a replacement on linked wallet rows unverified; writes online only |

### Reports, AI, assistant, bank import, notifications
| Touchpoint | Status | Gap |
| --- | --- | --- |
| Monthly report, budget and jar reports | OK | A16 |
| Savings report, `reports.insider` | **DEAD** | A05 |
| Report analysis | PARTIAL | A15 |
| AI entry | OK / PARTIAL | AI not configured is never shown up front; XLSX blocked when OCR is off |
| Assistant chat, read cards, wallet, jar and budget cards | OK | Wallet, jar and budget cards have no dismiss |
| Assistant transaction, transfer, category cards | **MISSING** | A02 |
| Bank import | PARTIAL | A09; 50 rows, no paging |
| Notifications and push | PARTIAL | Only budget alerts are produced; no tap handling |

### Account, auth, keys, feedback, offline, search, shell, settings
| Touchpoint | Status | Gap |
| --- | --- | --- |
| Sign-in | PARTIAL | A07 |
| Restore, logout | PARTIAL | A06; logout needs the network |
| Timezone, Face ID | PARTIAL | Free-text zone; no first-run prompt |
| API keys, MCP | PARTIAL | A18 |
| Feedback, changelog | PARTIAL | One load for both; no standalone changelog |
| Offline | PARTIAL | A10 |
| Search | PARTIAL | A12 |
| Navigation | PARTIAL | No row for Settings, Notifications, Reports; no deep link for debts, bank import, keys |
| Settings | MISSING | A11 |
