# Pre-release QA checklist — pepper rotation, backup v2, PIN & recovery policy

This is the **tickable worksheet** version of the prose "Pre-publish upgrade check" in
[`RELEASING.md`](../RELEASING.md). The prose explains *why* each behaviour exists; this document is
what a tester runs and signs off against.

It covers the program designed in the "salt rotation + backup v2 + PIN/recovery policy" plan
(≈ P0–P3): per-install pepper, the one-tap security upgrade, the self-describing backup format, and
the PIN / recovery-password policy. Code paths and their guard tests are listed in the
[Appendix](#appendix-where-each-behaviour-lives).

> **Why this is manual:** the side panel cannot be driven by Playwright
> ([`test/e2e/README.md`](../extension/test/e2e/README.md)). These are by-hand acceptance steps that
> the automated suite deliberately cannot reach (real `chrome.storage`, cross-profile import,
> clipboard, mid-flight Drive failure). The automated gates (`npm test`, `typecheck:gate`,
> `audit-code.sh`) are the first line; this is the second.

---

## 0. Fill in before you start

Record these so a failure can be reproduced and a pass can be attributed to a specific artifact.

| Field | Value |
|---|---|
| Date | |
| Tester | |
| Old **store** version (the one already shipping) | |
| New build version (`extension/package.json` → `version`) | |
| Chrome version | |
| OS | |
| New-build extension ID (store-mode, loaded unpacked) | |
| Path to the **previous** release ZIP (kept until §8 passes) | |
| Number of Chrome profiles used | A = upgraded, B = clean |

---

## ⛔ Critical prerequisite — build & load in STORE mode

`vite-config/base.ts` injects a manifest `key` **only for dev builds**, so a dev-loaded extension and
the store package get **different IDs → different `chrome.storage`**. An upgrade tested under the dev
ID never touches the real data and will fake-pass.

- [ ] The **new** build is loaded **store-mode** (`npm run build:chrome`, load `dist_chrome` unpacked, or install the store package) — **not** `npm run dev`.
- [ ] The **old** build in profile A is the actual **previous store version** (the one real users upgrade from), not another dev build.
- [ ] You have profile **B** = a clean Chrome profile (no SealX ever installed) for the cross-profile import in §4.

If these are not true, stop — the rest of the checklist is meaningless.

---

## 1. P0 — throttle & oracle (must NOT regress)

- [ ] **A wrong PIN costs exactly ONE throttle attempt, not two.** On an upgraded install, enter a
      wrong login PIN once, then check the count went up by 1 (10 attempts ≈ `10min × 2^(n-1)` before
      lockout, so a doubled count halves the user's attempts). A typo must not be billed twice across
      `KEY_MIGRATE` + login.
- [ ] **The upgrade is never a PIN oracle.** Repeatedly failing a `KEY_MIGRATE`-style attempt must
      not let an attacker distinguish "old PIN correct" from anything else via the return value or
      timing — the response is an opaque status, and each failure increments the persistent throttle.

## 2. P1 — per-install pepper & the one-tap security upgrade

Profile A currently holds a wallet created by the OLD build (public-pepper record, `pepperKind`
absent/legacy).

- [ ] **Upgrade prompt actually appears** after the first successful unlock on the new build. It is
      derived from the **live record's `pepperKind`** — if a transparent KDF bump mislabels a legacy
      row as current, the prompt silently never shows. Seeing it is the proof the mislabel bug is not
      present.
- [ ] **Accept → migrate.** After completing the upgrade: record re-keyed under the install pepper
      (`pepperKind: 'install'`), the **legacy row is `retired: true` (tombstoned, not deleted)**, and
      **signing still works with the same PIN and the same address**.
- [ ] **KDF bump keeps `pepperKind` honest.** A legacy row that only received the 100k→600k KDF bump
      must still report `legacy` (so its upgrade prompt survives), not `current`.
- [ ] **"Later" path is soft, never forced.** Click **"Later"** on three separate logins: the prompts
      count up; on the **4th login there is NO interrupt**, and **Key Management still shows the badge
      entry point**. The old record remains fully usable throughout.
- [ ] **Brand-new install (§ also used for profile B):** a fresh install on the new build provisions
      its install pepper, creates the record under it, and shows **no** upgrade prompt.

## 3. P2 — backup format v2

### 3.1 The file is self-describing

- [ ] Export from profile A, then `head -c 80 sealx.key` — it starts with `{"magic":"SEALX-EXP"`.
- [ ] The JSON declares its own `kdf.mode` = `"pbkdf2-sha256"`, `kdf.iterations` = `600000`, a
      per-file `kdf.salt`, and a `wallet.address` in the header. (`cat sealx.key` is plain JSON; the
      private key is the AES-GCM ciphertext.)

### 3.2 Portability — the whole point of v2 (no pepper in the key)

- [ ] Import that file into **profile B (clean install)** with the **generated** recovery password →
      succeeds, same address. This proves the bundle key is **install-independent**: a per-install
      pepper must NOT be part of it, or the backup would die on the new machine.

### 3.3 Three-generation import

- [ ] Import a **v1 (old) backup** back into profile A. It still opens. A v1 file is **flagged to the
      user** because it cannot declare which wallet it holds. Import must try the install-independent
      material **first**, then the install-pepper one.
- [ ] Import a **pre-`pkKdf` MD5-era** backup (if you have one) → still opens via the explicit
      generation fallback, no silent MD5 retry on every failure.

### 3.4 Error triage (was the old "Temporary code error" for everything)

- [ ] **Wrong recovery password** on a good file → the message points at the **password** ("check it
      and try again"), and the file is understood to be intact.
- [ ] **Deliberately corrupt / truncated / foreign file** → the message points at the **FILE**
      ("could not be opened … damaged … or needs a newer version"), NOT a hunt for a good password.
- [ ] **Unsupported / newer format** → distinguished from the above (its own reason), not collapsed.

### 3.5 Export reliability

- [ ] **Local write-on-success:** at the folder picker, **cancel** (or force a write error). There must
      be **no truncated / empty `sealx.key`** left behind — the file is created only on a successful
      write, not when the directory is chosen.
- [ ] **`pkHex` empty → loud error.** If no private key resolves for that PIN, export shows
      "Export failed: no private key found for this PIN" and produces **no** un-importable bundle.
- [ ] **Drive export is upload-then-delete.** Interrupt the Drive upload after the old file is
      located but before the new upload finishes (revoke the token / kill the network). The **previous
      backup on Drive must still be present** — a failed upload must never destroy the only copy.

## 4. P3 — login PIN policy

- [ ] **Weak-PIN dialog is advisory, never a wall.** On a new-wallet or Change-PIN screen type
      `123456` (also try `aaaaaa`, `qwerty`, `password`) → "This PIN is easy to guess" dialog appears
      and **"Use it anyway" works** and lets you proceed. A blocked path here is a *regression*, not a
      win.
- [ ] **"Choose a different PIN"** clears the input and lets a second attempt through.
- [ ] **Paste-truncation notice.** Paste `My P@ss1234` → the notice says only **6 letters/numbers were
      kept** (it becomes `MyPass`), and the *discarded* characters are reported, not silently dropped.
- [ ] **Case-sensitive end to end.** Set a mixed PIN `Ab1234`; it unlocks. Then confirm `ab1234` is
      **rejected**. The PIN boxes never case-fold (no mobile auto-capitalize trap).

## 5. P3 — recovery password (export screen)

- [ ] **Generated by default (~116 bits).** The export screen shows a generated 20-character password
      (confusable characters I/O/l/o/0/1 excluded).
- [ ] **Confirm gate.** "Export Now" / the export button stays **disabled until you tick "I have saved
      this password"** (`acknowledged`). Trying to export without it shows the confirm error.
- [ ] **Copy = exactly what you saw.** "Copy" puts the **exact displayed string** on the clipboard
      (clipboard write + selection fallback; if both fail it tells you to copy manually). What you
      encrypted == what you confirmed.
- [ ] **Regenerate resets the confirm.** "Regenerate" produces a new password and **clears the saved
      confirmation** (you must re-tick).
- [ ] **Custom path floor.** Switching to "write my own": rejects anything **< 12 characters**, fewer
      than **3 character classes**, common/dictionary values (e.g. `password`, `sealx`, `wallet`,
      `recovery`, `backup`, `secret` as substrings), repeated runs ≥4, sequences ≥4 (`abcd`/`1234`),
      keyboard rows (`qwerty`), leading/trailing spaces, and **non-printable-ASCII / look-alike**
      characters. Re-typing must match. (The generated path always remains available, so refusing a
      weak custom one never blocks an export.)
- [ ] **Import has NO minimum** (deliberate): an old backup written with a short (≥6) password still
      opens — this must not brick anyone's only copy.

## 6. P3 — weak-PIN re-flag on an EXISTING wallet

This is the scenario the feature exists for.

- [ ] Load the new build over profile A whose login PIN is `123456`; unlock once → **Home offers
      "Change PIN"**, and **declining it leaves the wallet fully usable** (signing unaffected).
- [ ] Change the PIN to a mixed one → the prompt does **NOT** come back on the next login (the fresh
      `strong` verdict replaces the old `weak`).
- [ ] If you used **"Use it anyway"** when setting a weak PIN, Home goes **straight to the Key
      Management badge** instead of interrupting again.
- [ ] After **three declined** prompts the interrupt **stops**; the badge remains as the entry point.

## 7. Content-script & first-paint regressions (bundled in this build)

Quick smoke of the other fixes riding along, so a release doesn't regress them:

- [ ] Service worker registers cleanly (no "registration failed, status 3"). Check
      `chrome://extensions` → Inspect views → service worker: no top-level-await load error.
- [ ] **Idle → first open does not flash Home.** After a long idle, clicking bind/sign opens the panel
      straight to **Login** (no Home frame), and the Login PIN field renders in its correct
      click-to-type state on first paint (no input-box ↔ "Click to enter PIN" flicker).
- [ ] **Stale content script after reload is quiet.** Reload the extension at `chrome://extensions`,
      then interact with an already-open test page: it must **not** throw
      `Uncaught Error: Extension context invalidated` — the script detaches and logs a single warning.

## 8. Rollback window

- [ ] Do **not** roll back below commit `6628fce` regardless: builds before it hardcode 100k and
      cannot read records written with `kdfVersion: 2`.
- [ ] **Tombstone keeps the window open:** rolling the store back below *this* build still unlocks an
      upgraded wallet (it falls back to the public-pepper legacy row) — **until the user re-forwards**.
- [ ] **Import intentionally wipes the key store including tombstones** (an import replaces the wallet;
      rolling back would resurrect a superseded key). Confirm this is expected, not a bug.
- [ ] **PIN reset deletes the old-material row** (not retires it) — after a reset the *previous* PIN
      must work nowhere.
- [ ] A **v2 backup is a NEW generation**: an older build cannot open it. Keep the **previous release
      ZIP** available (recorded in §0) until step 2 (§3.2/§3.3) passes in a staged rollout.

## 9. Sign-off

- [ ] All of §1–§8 pass **on a store-mode build**, recorded in §0.
- [ ] Automated gates green on the release candidate:
      `cd extension && npm test` · `npx eslint .` · `npm run typecheck:gate` · `bash scripts/security/audit-code.sh`.
- [ ] Previous release ZIP retained; staged rollout plan references this checklist.
- [ ] Proceed to extension release: `.github/workflows/release-extension.yml` on an `extension-v*` tag.

---

## Appendix: where each behaviour lives

| Area | Implementation | Guard test(s) |
|---|---|---|
| P0 throttle (single count) | `core/state/index.ts`, `core/utils/pin-throttle.js` | `test/pin-throttle.test.mjs`, `test/auth-verify.test.mjs` |
| P0 `pkKdf` on export / MD5 gate | `key-manage/export.tsx`, `core/utils/helper.ts` | `test/backup-v2.test.mjs`, `test/kdf-migration.test.mjs` |
| P1 install pepper (single-flight) | `entries/background/utils/install-pepper.js` | `test/install-pepper.test.mjs` |
| P1 upgrade policy / Later / badge | `entries/background/utils/upgrade-policy.js` | `test/upgrade-policy.test.mjs` |
| P1 legacy pepper literal kept | `core/background/index.ts` (`hashPinLegacy`) | `test/install-pepper.test.mjs`, `test/hashpin-await.test.mjs` |
| P1 tombstone survives | `core/state/index.ts`, `dbStorageWrapper` | `test/tombstone-survives.test.mjs`, `test/backup-durability.test.mjs` |
| P2 v2 envelope (magic/600k/address/AEAD) | `entries/background/utils/backup-v2.js` | `test/backup-v2.test.mjs`, `test/backup-roundtrip.test.mjs` |
| P2 three-generation import | `key-manage/import.tsx` (`verifyTempCode`) | `test/backup-import.test.mjs` |
| P2 Drive upload-then-delete | `core/google/drive.ts` | `test/backup-durability.test.mjs` |
| P3 PIN policy / case-sensitivity | `entries/popup/utils/pin-policy.js` | `test/pin-policy.test.mjs` |
| P3 weak-PIN confirm (advisory) | `key-manage/initialize`, `reset-pin` | `test/initialize-guard.test.mjs` |
| P3 existing weak re-flag | `entries/popup/...` + `upgrade-policy` | `test/pin-advisory.test.mjs` |
| P3 recovery-password policy | `entries/popup/utils/recovery-password.js` | `test/recovery-password.test.mjs` |
| SW no top-level await | `entries/background/utils/backup-v2.js` | `test/sw-no-tla.test.mjs` |
| Panel first-paint (route/mode) | `entries/popup/main.tsx`, `initial-route.js`, `pinInputMode.ts`, `usePopupType.ts` | `test/initial-route.test.mjs`, `test/panel-mode-prewarm.test.mjs`, `test/panel-reveal-routes-first.test.mjs` |
| Content context guard | `entries/content/context-guard.ts` | (source guard in `test/key-relay.test.mjs`) |
