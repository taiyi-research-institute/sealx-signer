---
'sealx-sdk': patch
---

Remove the unreachable `newPk`/`PkException` mismatch guard in `signBySealx` and the vestigial `newPk` account assignments. `SealxAccount.newPk` is only ever set to the empty string, so the guard could never fire; it is deleted rather than repaired. The public surface is unchanged: `newPk?` stays on `SealxAccount`, `PkException` stays exported, and every function keeps its signature — the `@throws {PkException}` note was dropped from `signBySealx`'s doc because the function no longer throws it.
