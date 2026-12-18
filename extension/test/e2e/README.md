# E2E & release-prep (bind / sign routing hardening)

This directory holds the end-to-end scaffold for the bind/sign security gates and the
release-prep notes for enabling auth enforcement. It is **not** part of `npm test`; it
needs a built extension plus a real browser.

## What the scaffold covers (and what it cannot)

The test file `bind-sign.e2e.mjs` uses the **bare `playwright` library** (not
`@playwright/test`) under the repo's existing `node --test` runner.

| Path | Automated? | Why |
| --- | --- | --- |
| Gesture open → first frame is bind/login, never Home | **No — manual** | The panel is a `chrome.sidePanel`; Playwright cannot open or script side-panel DOM. |
| Icon open with a pending cached request → no Home flash | **No — manual** | Same: data-driven side-panel startup, not observable via page APIs. |
| Page forges `sender:'popup'` via `postMessage` → no signature | **Attempted**; skipped when no browser | Drives a real page and forges a `BIND_PK`; asserts the background never returns a signature (rejects as `AUTH_INVALID` / `SESSION_*`). |

When Chromium cannot be launched (missing binary or no display) each test reports a
**skip** with the reason — it never fakes a pass. In this environment playwright@1.60
expects `chromium-1223` but the local cache only has `chromium-1208`, so all three skip
until `npx playwright install chromium` is run on a machine with a display.

## How to run

```bash
cd extension
npm run build                 # produce dist_chrome with the current source
npx playwright install chromium   # one-time: fetch the browser playwright expects
npm run test:e2e              # runs test/e2e/bind-sign.e2e.mjs (playwright, node --test)
```

`npm test` remains the fast unit suite (354 tests) and does **not** include the E2E.

## Manual verification checklist

Load the built `dist_chrome` via `chrome://extensions` → *Load unpacked* (Developer
mode), then verify each path by hand:

1. **Gesture open, no Home flash** — On a test page, click a `<button sealx>` element.
   The side panel must open directly to the **bind/login** surface. *Assertion: the first
   painted frame is bind/login, never the Home route.*
2. **Icon open with a pending cached request, no Home flash** — Trigger a pending
   bind/sign request, close the panel, then open the extension via the toolbar icon
   within the 60s cache window. *Assertion: the panel restores the pending request and
   never flashes Home.*
3. **Forged `sender:'popup'`** — From the page console (or the E2E test), `postMessage` a
   `bind-pk` / `sign` request with `sender:'popup'`. *Assertion: the background logs
   `[TRACE-AUTH:BG] sensitive request auth failed … AUTH_INVALID` and **no signature is
   produced**. With the gray switch off, the reply still fails a session/auth guard.*
4. **Cross-identity bind → `SESSION_MISMATCH`** (regression) — Bind for a different
   `userId`/`host` than the live session. *Assertion: the background replies
   `SESSION_MISMATCH`; the session is not mutated.*
5. **Cancel → SDK rejects immediately** (regression) — Press **Cancel** on the bind
   overlay. *Assertion: the in-page `bindSealx(...)` promise rejects right away with
   `cancelled` (it must not hang).*

## Soak → enforcement flip (`ENFORCE_AUTH`)

`ENFORCE_AUTH` (see `src/entries/background/index.ts`) defaults to **`false`** — the gray
switch verifies and logs the HMAC auth on sensitive handlers (`BIND_PK`, `SIGN`) but only
**rejects** when it is on:

```ts
const ENFORCE_AUTH = import.meta.env.VITE_ENFORCE_AUTH === 'true'
```

To flip:

1. Run a **production soak** with enforcement off and confirm, from the `[TRACE-AUTH:BG]`
   logs, that **no legitimate traffic is rejected as `AUTH_INVALID`** across all signing
   flows (connect → bind → sign, panel reopen, fullscreen, SW restart).
2. Once clean, rebuild with enforcement on and re-verify the manual checklist:
   ```bash
   VITE_ENFORCE_AUTH=true npm run build
   ```

Notes on the auth secret:

- It is **per-`sessionId`**, issued at PIN login.
- It lives **only in `chrome.storage.session`** (cleared on browser close), **never** on
  disk.
- It is **never returned to the page** or the SDK. The `LOGIN` reply that carries it is
  restricted to panel-origin requests (`isPanelOrigin`, i.e. no transport `tabId`, so a
  content-script-forwarded page request is rejected before any secret is issued). All
  identity/PIN/secret handlers (`LOGIN`, `BIND_PK`, `SIGN`, `PK_HEX`, `RESET_PIN`,
  `CHECK_PIN`, `KEY_MIGRATE`, `INITIALIZE`, `IMPORT_KEY`, `VERIFY_TEMP_CODE`) share this
  guard, so a web page cannot forge `sender:'popup'` to reach them — the content-stamped
  `header.tabId` always reveals page origin.

## Known release follow-ups

Both items originally tracked here are now resolved:

- **`.d.ts` coverage for plain-`.js` modules — done.** The bind/sign plan's new plain-JS
  modules (`providers/panel-identity`, `providers/startup-request`,
  `entries/background/utils/{auth-store,nonce-store,stamp-request,verify-request-auth,bind-guard,user-record}`,
  `core/state/auth-secret-util`) and the pre-existing `pin-throttle` now ship hand-written
  `.d.ts`, so every `import` from TS typechecks. This dropped the whole `TS7016` batch (and
  the `@ts-expect-error` in the bind page) from the typecheck baseline (100 → 85 errors).
  The one remaining `as unknown as BindFailure | null` cast in `bind-pubkey/index.tsx` is a
  deliberate narrowing of the untyped `bindKey()` return value, **not** a missing declaration.
- **Typecheck CI gate — done.** The esbuild build still does not typecheck, but
  `npm run typecheck:gate` (a committed-baseline ratchet over `tsc --noEmit`) now runs in CI
  at `.github/workflows/security.yml`.
