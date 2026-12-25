---
"plugboard": patch
---

When an authorization server offers dynamic client registration but refuses it, connecting now fails with `client_registration_required` instead of `upstream_error`, so the connect button asks an admin for a client ID and secret.
