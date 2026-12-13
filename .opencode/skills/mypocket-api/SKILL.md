---
name: mypocket-api
description: Use the current MyPocket owner API or MCP to read finances, manage transactions, wallets, jars, budgets, Travel, portfolio and reports, or handle reviewable AI proposals. Load before calling MyPocket endpoints or writing an API client.
---

# MyPocket API

1. Identify the deployment and read its `GET /api/v1/docs/doc.json` Swagger document before selecting a REST route. For MCP, discover the current tools and input schemas with authenticated `tools/list` at `/api/v1/mcp`. The local source snapshot is `backend/docs/swagger.json`; the deployed contract may differ.
2. Obtain a user-created owner API key through the Account UI and send `Authorization: Bearer <key>`. Keep the key out of source, logs, screenshots, notes and retained chat. Do not send a payload `user_id`; the authenticated principal determines ownership.
3. Read the current resource and its version before updating or deleting it. Use the route's documented `expected_version` or `base_version`. Generate one `Idempotency-Key` per logical write where supported; retry only the identical body with the same key. Recover ambiguous AI-entry submissions by `request_id` GET before considering another POST.
4. Choose the route from [current API map](references/current-api.md). Read the live schema for required fields and response shape. Show any AI proposal or irreversible financial change to the user for review before confirming it.
5. Check the response and then re-read the affected resource/report. On `409`, fetch current state and resolve the conflict explicitly. On `401`/`403`, stop and request appropriate account access. Respect `Retry-After` on `429`; bound `5xx` retries and keep mutation identity stable.

The archived `disappointed_app/skills/mypocket-api` documents a different API generation. Use this skill and the active Go Swagger/MCP catalog for current MyPocket work.
