# Native authentication

Entry: unauthenticated AppRoot; email/password submit creates normal session.
Returning enrolled owner may use Face ID even after logout via independent
device credential. Restored active session can enter biometric lock screen.

Bases: MPTextField/MPSecureField, MPButton, MPStatusMessage, shared typography.
Email/password manager/paste remain supported. Pending prevents duplicate
submit; failure retains email, shows non-enumerating error. No Google login UI.
Face ID cancellation/network error does not erase enrollment; invalid/expired
credential asks password sign-in. Enrollment/forget rules: [guide](../../../guides/face-id.md).
Current Face ID missing report requires physical-state reproduction, not
silent security relaxation. [Entries and proof](../../platforms/ios-screen-registry.md).

## Web refresh session boundary — 2026-12-08

The root web app uses the stored login session's Bearer token. A request may
refresh an expired token only when the session that started that request is
still current. The refresh result is saved and the request retried only after
that identity check passes again. Logout, account switch and a completed token
rotation stop a stale request instead of borrowing another session's token.
Concurrent 401s from the same session share one refresh. This is enforced in
`app/src/services/api.ts` and reproduced with deferred requests in
`app/scripts/auth-refresh.test.mjs`.
