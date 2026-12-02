# Errors

Read `structuredContent.status` and `structuredContent.body.code` and `detail`.

| Status | Meaning | Do |
| --- | --- | --- |
| 400 | Invalid arguments or a business rule | Fix the arguments; do not resend unchanged |
| 400 `MCP_INVALID_ARGUMENTS` | The call did not match the tool schema | Check required fields and types |
| 404 | Not found, or not the owner's record | List again |
| 409 | Stale version, key reused for other content, or a linked record blocks the change | Re-read, explain, ask |
| 503 | A provider or feature is unavailable | Report it; do not loop |
| 502 `MCP_RESPONSE_TOO_LARGE` | Result too big | Narrow `from`/`to` or lower `limit` |
| 504 `MCP_DEADLINE_EXCEEDED`, 408 | Unknown whether the write happened | Repeat with the same key, or read back if the tool has no replay |
