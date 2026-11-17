---
artifact_type: detail_design
id: APPLE-SHORTCUTS-AI-ENTRY-20261117
status: verified_local_device_uat_open
owner: shared
updated: 2026-11-17
trace:
  implementation: ../../../mobile-ios/MyPocketIOS/App/AppShortcuts.swift
  validation: ../VALIDATION_MATRIX.md
  api_route: ../../architecture/API.md
---

# Apple Shortcuts entry point for AI transaction capture

The first Shortcuts slice exposes one discoverable app shortcut, **Ghi giao
dịch bằng AI**, which opens MyPocket's existing authenticated AI entry/review
screen. The shortcut does not receive wallet/category IDs, call the ledger API,
or approve a proposal by itself. The user still reviews and confirms inside
the app, preserving the existing no-write-before-review boundary.

The shortcut uses the stable `mypocket://app/ai-entry` route already handled by
the app. It remains useful from Siri, the Shortcuts editor, Home Screen and
the Action button without adding a second authentication or draft-storage
path. Passing free-form text or financial identifiers through shortcut query
items is intentionally deferred until an owner-scoped App Intent contract and
privacy review exist.

Verification: the native target compiles and route/App Intent model tests pass
locally. Manual Shortcuts gallery exposure and locked-device behavior remain
iOS-device UAT gates; the shortcut still cannot write or approve a transaction
without the existing in-app review step.

The shared code-only integration evidence is recorded in
[`INTEGRATION-VERIFICATION-20261117.md`](../INTEGRATION-VERIFICATION-20261117.md).
