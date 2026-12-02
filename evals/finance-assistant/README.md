# Finance Assistant evaluation cases

`cases.json` is a synthetic, machine-readable contract pack for the Go
advisor harness. It contains no production IDs, credentials, prompts from
real users, or financial rows.

`reliability-cases.json` is the expanded 31-case reliability matrix used by
the release plan. It covers Vietnamese date ranges, catalog ambiguity, owner
isolation, reports, proposals/CAS, jars/budgets, reset lifecycle and the typed
`finish_answer` grounding boundary. It is a deterministic fixture catalog and
does not call a provider or production database by itself.

`TestAdvisorReliabilityFixtureSchema` checks its metadata, IDs, required case
groups and that declared tool names exist in the production registry. It does
not execute the 31 prompts and is not an intent/accuracy score. Regression
tests named `TestAdvisorReview*` run the real service/orchestrator with scripted
provider responses to exercise snapshots, evidence, repair, budgets and context.
PostgreSQL `TestAdvisorReaperRechecksCandidateLeaseUnderLock` and
`TestAdvisorContextStatePersistsWithOwnerGenerationIsolation` cover persistence.
These contract tests do not establish how well a live model selects tools.

The deterministic harness uses the production orchestrator and tool registry
with a synthetic finance reader. It asserts owner propagation, local-calendar
range normalization, deterministic amount/card data, missing-data behavior,
unsupported banking rejection, injection boundaries, and proposal-only action
semantics. The scripted provider is a test double; it does not force routing in
production.

The opt-in live matrix is separate:

```text
cd backend && AI_ADVISOR_QUALITY_LIVE=1 go test ./internal/infrastructure/ai -run TestLiveAdvisorQualityMatrix -count=1 -v
```

Live runs use the configured provider and this synthetic reader only. They must
never use production data or confirmation/write endpoints. A skipped or
provider-unavailable live run is not a quality pass.

## Live reliability run

`TestLiveAdvisorReliabilityMatrix` sends the 31 prompts, one stateless turn each,
to the configured provider against the synthetic reader and records which tools
the model called:

```text
cd backend && AI_ADVISOR_RELIABILITY_LIVE=1 AI_ADVISOR_RELIABILITY_REPORT=/tmp/report.json go test ./internal/infrastructure/ai -run TestLiveAdvisorReliabilityMatrix -count=1 -v
```

Override `AI_MODEL` to compare models. Three lifecycle cases (CAS error,
confirmation, reset) need earlier turns and are reported `not_measured`. A case
fails when the expected tool is not called, even if the model asked a sensible
clarifying question; the runner does not yet record answer text.

### Result 2026-12-02 (one run per model, grounding off)

| Model | Pass | Fail | Not measured | Median / p90 latency | Run errors |
| --- | --- | --- | --- | --- | --- |
| DeepSeek-V4.1-Flash | 21 | 7 | 3 | 4.3 s / 13.0 s | 0 |
| GLM-5.3-Flash | 21 | 7 | 3 | 7.3 s / 17.7 s | 0 |
| Qwen3.8-27B | 21 | 7 | 3 | 6.3 s / 21.1 s | 1 |
| gpt-oss-120b | 19 | 9 | 3 | 3.5 s / 7.3 s | 5 |

Five cases failed on every model: `wallet-choice`, `jar-create-proposal`,
`transaction-update-cas`, `transaction-delete-cas`, `transfer-proposal`. Their
prompts omit a month, a selected transaction or a wallet, and the jar tool tells
the model to ask for the month, so these point at the prompts and tool contract,
not the model. The provider key returned HTTP 402 for the vendor-prefixed models
(Alibaba, Azure, Google, Z.ai, Minimax), so those were not compared.

### After the jar month fix (2026-12-02, DeepSeek-V4.1-Flash, two runs)

`propose_create_jar` now defaults a missing month to the current account month.
`jar-create-proposal` passed in both runs. Totals 24 and 22 pass of 28 measured
(run-to-run variance of about two cases). The 13 older live cases all passed.
Still failing in both runs: `wallet-choice`, `transaction-update-cas`,
`transaction-delete-cas`, `transfer-proposal`.
