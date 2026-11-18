# Local release gate

## API and worker production preflight

From the repository root, run the Go suite, build the Linux amd64 runtime
images, then verify the Go API, worker, schema and local web proxy on
disposable PostgreSQL and Redis. Match the smoke schema version to the
`MYPOCKET_MIGRATION_VERSION` declared in `.gitlab-ci.yml`. The web image is
used by local preflight. The production route serves the Go API directly.

```sh
(cd backend && go test ./... -count=1)
docker build --platform linux/amd64 -f backend/Dockerfile -t mypocket-preflight/api .
docker build --platform linux/amd64 -f app/Dockerfile -t mypocket-preflight/web .
sh scripts/mypocket-smoke-images.sh mypocket-preflight/api mypocket-preflight/web 58
sh scripts/mypocket-promotion-contract.test.sh
```

Create the protected source tag after preflight and
[release readiness](../releases/README.md) pass.

## Web and PWA checks

The web release gate is intentionally runnable without production credentials
or a live AI provider:

```sh
cd app
npm run check:design
npm run typecheck
npm run test:release-gate
npm run build
```

`test:release-gate` checks the PWA manifest, service-worker registration and
install prompt contract, then runs the AI entry unit/browser fixture. The AI
fixture verifies the one-shot review flow, proposal edits/approval/rejection,
twenty-file attachments, shared controls and mobile-sized interaction state.
It does not claim provider quality or OCR availability; those require the
separate live-provider checklist and configured staging credentials.

The install prompt stores the deferred browser event only after
`beforeinstallprompt`, calls `prompt()` only from the user's click, and keeps
API routes out of the service-worker cache. A browser that does not expose the
install event simply renders no prompt.
