---
artifact_type: bug
id: WEB-ASSISTANT-OMITTED-FIELDS-20261210
status: resolved
owner: shared
updated: 2026-12-12
source: WEB-ASSISTANT-GENERIC-CONFIRMATION-20261210
---

# Assistant update cards omit destructive changes

## Expected and actual behavior

The owner should see every field that a confirmation will change. In the
disposable real-API/browser run, `propose_update_transaction` changed an
existing amount while omitting `occurred_at` and `note`. The card showed no
date or note row, yet confirm reset the transaction's instant to server now
and cleared its note. `propose_update_category` changed a name while omitting
`wallet_ids`, `parent_id` and `icon_key`. The card showed only name/kind, yet
confirm removed its wallet link and parent and reset the icon to `tag`.

## Reproduction and root cause

`cd app && node --test scripts/assistant-generic-siblings-real-api.test.mjs`
passed 1/1 on a unique PostgreSQL/Redis/Go/Vite/Chromium stack while asserting
both effects against the API and read-only SQL. The test records `OMITTED-FIELD
EFFECT` diagnostics and treats these as findings, not accepted parity.

The advisor tool stores only model arguments in the proposal view.
`ConfirmAction` marshals that view directly into the canonical handler. The
transaction handler defaults an empty instant to now and normalizes a missing
note to null in its full replacement. The category interactor defaults a
missing icon to `tag`, writes a missing parent as null and replaces wallet
links from the missing list. The browser card hides these absent fields.
`recategorize_transaction` rebuilds a payload from the existing row and
preserves its other fields; it is a working comparison path.
The current iOS `AssistantActionProposal.rows` also omits absent date/note and
does not list category wallet scope, parent or icon. The shared backend
behavior is a native review risk as well as a web parity risk.

Hypothesis: model argument omission becomes an unreviewed data mutation
because proposal validation and the confirm dispatcher do not distinguish
"unchanged" from "clear" for these update actions.

## Resolution and verification (2026-12-12)

Approved contract implemented end to end:

1. **Proposal tools (`backend/internal/usecase/ai_advisor_tools.go`):**
   - `propose_update_transaction` persists only explicitly supplied optional
     fields (`occurred_at`, `note`, `included_in_reports`). Passing `"note": ""`
     persists an explicit clear (`""`), while omitting `note`, `occurred_at`, or
     `included_in_reports` omits the key from the persisted view.
   - `propose_update_category` persists only explicitly supplied optional fields
     (`parent_id`, `wallet_ids`, `icon_key`). Passing `"parent_id": ""` or
     `"wallet_ids": []` persists an explicit clear, while omitting them omits
     the keys from the persisted view.
2. **Confirmation dispatch (`backend/internal/controller/http/ai_advisor_handler.go`,
   `backend/internal/infrastructure/repository/category_postgres.go`):**
   - `CategoryPostgresRepository.FindPersonal` now loads `WalletIDs` so update
     dispatch sees the complete current category row.
   - `ConfirmAction` for `update_transaction` and `update_category` rebuilds the
     canonical payload from the existing persisted row, preserves omitted
     optional fields (and server-owned `jar_id`), applies explicit clears only
     when present in the persisted proposal view, and preserves atomic
     `expected_version` conflict checks.
3. **Web review card (`app/src/atomic/molecules/FinanceAssistantPart.tsx`):**
   - Explicit clears (`Ghi chú: Xóa ghi chú`, `Nhóm cha: Bỏ nhóm cha`,
     `Ví áp dụng: Tất cả ví (bỏ giới hạn)`) and explicit optional values
     (`Tính vào báo cáo`, `Nhóm cha`, `Ví áp dụng`, `Biểu tượng`) are rendered
     before confirm and checked in first-dispatch proof.

Verification (2026-12-12):
- RED → GREEN backend tests: `go test ./internal/usecase/... ./internal/controller/http/... -count=1` PASS (new `TestAdvisorUpdateProposalsDistinguishOmissionFromExplicitClear`, `TestAdvisorConfirmTransactionUpdatePreservesOmittedFieldsAndSupportsExplicitClear`, `TestAdvisorConfirmCategoryUpdatePreservesOmittedFieldsAndSupportsExplicitClear`).
- `cd app && node --test scripts/ai-advisor-generic-confirmation-ui.test.mjs` — PASS 18/18 (including explicit-clear card display and proof at 375 px).
- `cd app && node --test scripts/assistant-generic-siblings-real-api.test.mjs` — PASS 1/1 (SQL + API verify preserved `occurred_at`/`note` on `update_transaction` and preserved `parent_id`/`wallet_ids`/`icon_key` on `update_category`).
- `cd app && node --test scripts/assistant-generic-real-api.test.mjs` — PASS 1/1.
- `cd app && npm run check:design && npm run typecheck` — PASS.

## Scope and trace

Affected: advisor tool schemas/validators, `ConfirmAction`, transaction and
category update dispatch, web and native review cards, provider evaluations, human web
guide and agent-readable tool/API reference. No migration is expected. See
[design](../tickets/WEB-ASSISTANT-GENERIC-CONFIRMATION-20261210-DETAIL_DESIGN.md),
[backlog](../BACKLOG.md), [validation matrix](../VALIDATION_MATRIX.md),
[screen spec](../../design/pages/finance-assistant/README.md) and
[web guide](../../guides/web.md).
