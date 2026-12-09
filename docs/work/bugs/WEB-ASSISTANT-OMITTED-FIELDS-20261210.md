---
artifact_type: bug
id: WEB-ASSISTANT-OMITTED-FIELDS-20261210
status: blocked
owner: shared
updated: 2026-12-10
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

## Decision required before fix

Choose the update contract for omitted fields. Recommended: an omitted field
means **preserve the current value**, while an explicit clear uses a distinct,
validated representation and is shown on the review card. Keep the persisted
row version/snapshot check so a stale card cannot apply. A full replacement
contract is possible only if the tool requires all affected fields and the
card shows them before confirm. This is an API/proposal semantics decision;
`AGENTS.md` Rule 10 and the debugging standard require design review before
changing it. No product fix has been made in this work item.

## Scope and trace

Affected: advisor tool schemas/validators, `ConfirmAction`, transaction and
category update dispatch, web and native review cards, provider evaluations, human web
guide and agent-readable tool/API reference. No migration is expected. See
[design](../tickets/WEB-ASSISTANT-GENERIC-CONFIRMATION-20261210-DETAIL_DESIGN.md),
[backlog](../BACKLOG.md), [validation matrix](../VALIDATION_MATRIX.md),
[screen spec](../../design/pages/finance-assistant/README.md) and
[web guide](../../guides/web.md).
