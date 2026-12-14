# Public Swagger exposure — 2026-12-14

Status: in_progress. Owner requested immediate closure and removal.

## Reproduction and cause

`GET https://money.dungxbuif.com/api/v1/docs/doc.json` returned 200 before
mitigation. The application router mounted `ginSwagger` at an unauthenticated
route and redirected `/docs` to it. Both API and web edge routers accepted
these paths. The expected result is 404 for all public documentation paths.

## Response and design

The homelab-ops Pi5 route publication has already excluded `/api/v1/docs`
and `/docs` (including their descendants) from both MyPocket routers. Its
rollback-capable playbook verified public 404 responses and healthy API/web.
Remove the application handlers and imports, retain generated OpenAPI files in
the source repository for local contract tests, and remove live Swagger links
from human and agent-facing guides. No data, schema, or owner API changes.

## Verification

Add a router regression test for 404 on the blocked paths; update route
inventory expectations; run focused Go tests, vet, and public URL probes.
Reconcile architecture/API, web/iOS handoff guides, `llms.txt`, validation
matrix, context, backlog, and release notes. Production application deployment
must follow the frozen source tag and ops digest promotion contract. The edge
mitigation stays in force independent of application release timing.

## Evidence and remaining release gate

- Before mitigation: public Swagger JSON returned 200.
- Pi5 publication: 23 tasks OK, three changed, no failures; rollback copy
  retained at `/home/dungxbuif/edge/traefik/mypocket-route.thz0pjw2/previous.yml`.
- External probes: `/api/v1/docs`, `/api/v1/docs/`, `/api/v1/docs/doc.json`,
  `/api/v1/docs/index.html`, `/docs`, `/docs/` returned 404; health returned 200.
- Local Go: `go test ./internal/controller/http ./cmd/api` passed after route
  removal. Production API still runs its previous image until a protected
  source-tag release promotes a new digest through homelab-ops.

## Release attempt — 2026-12-14

The owner authorized release. Source tag `prod-0.0.16` built and promoted
successfully, but the ops deploy health gate still required public Swagger UI
to return 200. The release failed and the rollback restored the previous API,
worker and web digests. The edge continues to return 404 for Swagger. Ops
commit `e78c1ff` changes the health gate to require 404 and includes a
regression test; the next source tag is `prod-0.0.17`.
