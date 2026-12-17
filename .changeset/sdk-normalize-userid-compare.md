---
'sealx-sdk': patch
---

Fix the outbound-send hook so a numeric `userId` no longer wipes the session. `SealxAccount.userId` is `string | number` (a DApp may call `initSealx(123)`), while the wire `SealxHeader.userId` is a string, so the raw `!==` comparison was always true for a numeric id — it reset `header.sessionId` on every send and the wallet reported "not connected". Both sides are now compared as strings, and when no account is bound the request is left untouched instead of being stamped with an empty userId. No signature or shape changed.
