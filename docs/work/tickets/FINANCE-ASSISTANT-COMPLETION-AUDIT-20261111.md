---
artifact_type: implementation_audit
id: FINANCE-ASSISTANT-COMPLETION-AUDIT-20261111
status: verified_local_integration_uat_open
owner: shared
---

# Finance Assistant completion audit

## Intended behavior

The external Python service remains the channel-neutral Finance Assistant for
the native app and Telegram. MyPocket stays the authentication and ledger
authority. Every owner has an opaque durable workspace, app and channel
transcripts remain separate, trusted memory is shared, and PostgreSQL remains
authoritative over Markdown projections.

This completion pass adds the missing model-selected read-tool loop. The model
may choose only `home`, `wallets`, `transactions`, `budgets`, and `jars`.
Owner identity and the short-lived `mpa_` credential are injected by the
service and never supplied by model arguments. No write tool or direct ledger
mutation is exposed.

## Reconciliation matrix

| Requirement | Current evidence | Completion action |
|---|---|---|
| Separate Python/LangGraph service | Deployed API/worker and PostgreSQL checkpointer/store | Keep architecture unchanged |
| App plus multiple Telegram adapters | Backend proxy, native adapter UI, owner-scoped adapter rows, production Telegram E2E | Re-run regression suite and retain channel-neutral contracts |
| Per-owner memory, dreaming, Markdown workspace | Owner-scoped memories/dream candidates and atomic mode-0600 projections | Add no new authority; verify regression and production-safe evidence |
| Agent-selected finance reads | Current runtime eagerly fetches `home` and `wallets`; keyword-selects `transactions`; capabilities reports no tools | Implement bounded allow-listed tool loop and publish read-tool catalog |
| Financial writes | No client mutation API; reserved draft schema only | Keep disabled and test that model cannot request writes |
| Durable runs and isolation | PostgreSQL run/Telegram queues, signed assertion, delegated credential vault | Run full unit and PostgreSQL integration suites |
| Backup and restore | Scripts and runbook exist; production restore drill not claimed | Validate scripts statically and run an isolated disposable restore drill before claiming completion |
| Production state | `prod-1.3.19` Telegram/model/ledger path passed | Release only through one new protected `prod-<semver>` tag after all gates; user must rotate disclosed bot token |

## Implementation evidence

- Exact five-tool read catalog, bounded parameters and deterministic rich parts:
  focused tests pass.
- Model-selected tool loop: owner/delegation propagation, multiple calls,
  invalid/write rejection, three-round cap, five-call round cap, eight-call
  turn cap, aggregate result bounds and one 240-second turn deadline pass.
- Real-client timeout and malformed-JSON failures normalize to safe,
  credential-free unavailable context rather than failing the durable run.
- Production Telegram E2E found that explicit memory was persisted and recalled
  correctly on the next turn, but the acknowledgement falsely claimed memory
  was unavailable. The prompt contract must state that successful explicit
  remember requests are persisted by the service; a focused model-envelope test
  must fail before the prompt is corrected.
- `prod-1.3.20` app pipeline `#884` and ops receipt pipeline `#886` passed. The
  production Telegram jars-read and subsequent memory recall passed; the prompt
  regression failed then passed locally and requires its immutable patch receipt.
- `prod-1.3.21` app pipeline `#888` and ops receipt pipeline `#890` passed,
  including protected deploy and production verification jobs. A new Telegram
  explicit remember request received a truthful durable-memory acknowledgement.
  Implementation and release gates are complete; rotating the disclosed bot
  token remains an owner-only credential action.
- The earlier release checkpoint passed 53 tests without PostgreSQL and 54 with
  an isolated PostgreSQL 17 integration database; the current suite is
  79/81 respectively, with both PostgreSQL integration cases now creating and
  dropping unique schemas instead of truncating shared tables.
- Backend controller HTTP package passes 316 tests. Focused native model tests
  pass on iPhone 16 Simulator; project, base-component and icon-catalog guards
  pass.
- Disposable backup/restore passes checksum verification, retains one trusted
  memory, separate app/Telegram histories, owner isolation and mode-0600
  Markdown projections. Production DR remains a distinct operations exercise.
- The current non-PostgreSQL suite passes 79 tests with two PostgreSQL-only cases
  skipped in this workspace. Memory correction target selection is now
  owner-scoped and transaction-bound in PostgreSQL, with shared topic policy,
  active-row filtering and lease-generation protection for dream retries.
- A disposable PostgreSQL 17 run now passes 81 tests, including the restart
  durability case plus concurrent correction locking and lease-generation
  preservation. Each integration case uses its own migrated schema; the
  container was isolated and removed after verification. Production
  migration/DR remains a separate gate.
- Local rerun on 2026-11-17 executes the complete Python suite: 87 passed and 2
  environment-gated PostgreSQL cases skipped. A separate disposable PostgreSQL
  17 integration run passed 3 tests; the temporary container was stopped after
  verification. This is local evidence only and does not claim a production DR
  drill or live Telegram/provider acceptance.
- The native target now publishes one App Intent shortcut, `Ghi giao dịch bằng
  AI`, which opens the existing review-first AI entry route. It carries no
  financial identifiers and cannot approve or write a ledger row by itself;
  manual Shortcuts gallery/device UAT remains pending.

## Local integration checkpoint — 2026-11-17

The requested code-and-integration pass is complete without UAT. A fresh
disposable PostgreSQL 17 backup/restore drill passed checksum validation,
restored one memory, preserved separate app/Telegram histories, retained owner
isolation, and preserved mode-0600 Markdown projections. Current local
evidence is 87 Python tests with two environment-gated skips, three dedicated
PostgreSQL integration tests, 946 Go backend tests, and 168 focused native
simulator tests with zero failures. Production deployment, live provider or
Telegram probing, physical-device Shortcuts acceptance, and credential
rotation remain explicit gates rather than claims of completion.

## Affected contracts

- `finance-assistant/src/finance_assistant/agent.py`: bounded tool-selection loop.
- `finance-assistant/src/finance_assistant/mypocket.py`: explicit read-tool catalog and execution result conversion.
- `finance-assistant/src/finance_assistant/api.py`: truthful capability catalog.
- `finance-assistant/src/finance_assistant/persistence.py`: owner-locked memory correction and monotonic dream-job lease generation.
- `finance-assistant/src/finance_assistant/memory_policy.py`: shared active-topic matching policy for in-memory and PostgreSQL persistence.
- Tests: tool selection, parameter validation, maximum rounds, error behavior,
  rich parts, read-only enforcement, owner/delegation isolation.
- Architecture, user guide, operations runbook, validation matrix and
  AI-readable Markdown references: reconcile candidate wording with what is
  actually verified.

## Verification plan

1. Add failing focused tests for a model selecting one or more read tools,
   invalid/unknown/write calls, bounded rounds and typed response parts.
2. Implement the minimal LangGraph-compatible tool loop and pass focused tests.
3. Run the complete Finance Assistant test suite and backend proxy tests.
4. Run PostgreSQL integration and an isolated database-plus-workspace restore
   drill without touching production data.
5. Reconcile docs and release through the frozen homelab tag/receipt contract.
6. Verify native app and Telegram read paths, memory recall, channel separation,
   health, queues and unrelated service health. Never print secrets or financial
   payloads in evidence.

