---
artifact_type: release_note
version: 0.0.4
date: 2026-12-02
status: verified
source_tag: prod-0.0.4
source_commit: e5f861ae590e2aaf6869a96235380dac526e0272
---

# MyPocket 0.0.4 — parity server work and MCP agent contract

## Scope

See the `prod-0.0.4` entry in [CHANGELOG](CHANGELOG.md). One additive migration
(000059). MCP clients that call balance adjustment, edit or delete must send an
`idempotency_key` and `expected_version`.

## Verification before tagging

- `go vet ./...` clean; full backend suite on a disposable migrated PostgreSQL
  and Redis: 1187 passed, 0 failed, 17 skipped (they need a live provider,
  an external service or private data).
- Linux/amd64 API image built from the merged tree; local smoke reached clean
  schema 59, then API health, OpenAPI and one worker pass succeeded. The web
  image and its nginx proxy smoke were not run (the web service is dormant and
  not part of this release).
- Promotion contract fixture and rollout preflight scripts pass with schema 59.
- Not verified locally: migration against production-sized data, the amd64 CI
  build, a physical device.

## Production acceptance

- Protected app pipeline #149 passed for source tag `prod-0.0.4` (release:main, build:image, promote:homelab-ops). Promotion created the ops receipt tag `mypocket-prod-0.0.4`.
- Protected ops pipeline #150 passed validate, deploy and verify jobs on the `cd-production` runner. The job logs are terse; the contract's detailed checks are not reproduced here.
- Independent checks after the pipeline: public `GET /api/v1/health` returned 200 `status=ok`, and the live OpenAPI document (119 paths) lists `location_label`, `remind_at` and the transaction list `cursor` parameter, which exist only in this release.
- Not checked: the migration receipt's schema number and digest were not read from the ops artifacts; authenticated reads against production data were not made.

### Incident during the release

The wildcard certificate `*.dungxbuif.com` expired on 2026-12-01. The Pi5 Traefik
container had been recreated without the Cloudflare DNS token, so DNS-01
renewal could not run. After the tag was pushed, the token was supplied to the
container through a file, Traefik issued a new certificate (valid until
2027-03-02) and the queued app jobs then completed. Follow-ups: store the token
in the secret vault, put the Traefik definition under IaC and alert on
certificates with less than 14 days left.

## Rollback

Use the `homelab-ops` rollback policy and the previous immutable production
spec. Do not deploy with SSH/Portainer and do not create a manual receipt tag.
Migration 000059 is additive; restoring the schema is a separate recovery
decision.
