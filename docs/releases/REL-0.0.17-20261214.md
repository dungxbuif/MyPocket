# MyPocket 0.0.17 — 2026-12-14

Production source tag `prod-0.0.17` points to MyPocket `main` commit
`cba46f464e68700b162f8a2d2e88cbffbc0712ac`. Application pipeline
[#190](https://gitlab.dungxbuif.com/homelab/mypocket/-/pipelines/190)
built immutable API and web digests and promoted the internal
`mypocket-prod-0.0.17` receipt. Ops pipeline
[#191](https://gitlab.dungxbuif.com/homelab/homelab-ops/-/pipelines/191)
passed validation, VM100 deployment and independent production verification.

- API and worker: `sha256:1f37d3bfe6df20ed92d0107c571e188f423ee294e8dc049a6a71e0cb343b87d7`, 1/1 each.
- Web: `sha256:1d04a6bf2570a1c945de12f7dcaf7a34a0b56d633263edcf74d4e9905be00d9e`, 1/1.
- Public `/api/v1/health`: 200; `/api/v1/docs/doc.json` and `/docs`: 404.
- The new API container itself returned 404 for Swagger JSON, and
  unauthenticated public `/api/v1/mcp` returned 401.
- Public `llms.txt` and web help now state that generated OpenAPI is in the
  source repository and public Swagger is closed.
- Database migration remained at declared version 64; the ops pipeline owns
  the migration and rollback policy.

The previous `prod-0.0.16` attempt built and promoted but failed the old
Swagger-200 health gate and restored the prior service digests. Ops commit
`e78c1ff` corrected that gate before this release. See the
[incident record](../work/bugs/PUBLIC-SWAGGER-EXPOSURE-20261214.md).
