# SealX bind/sign test page

A complete, working integration harness for the SealX SDK's **bind** and **sign** flows.
It loads the real SDK (bundled from `packages/sealx-sdk/src`), drives every public call, and
uses the SDK's `sealx-component` gesture bridge so the Chrome side panel actually opens.

This is a **static** page (no framework, no bundler for the page itself). Production apps
`import { bindSealx, signBySealx, … } from 'sealx-sdk'`; this page uses the same API via a
single self-contained bundle exposed as `window.SealX`.

## Why a static page + a local server

The extension's content script is registered with `"matches": ["http://*/*", "https://*/*"]`,
so it **only runs on http(s) pages**. Opening `index.html` as `file://` means the SDK's gesture
bridge and the inpage bridge never load and nothing works. `serve.mjs` serves the directory over
`http://127.0.0.1` so the page is a normal web page as far as the extension is concerned.

The SDK's published `dist/` is `preserveModules` with **external** deps (`ethers`, `crypto-js`,
`lodash`, `rxjs`, `@noble/hashes`, `webextension-polyfill`) — a static page has no resolver for
those, so `build-sdk.mjs` bundles the SDK **from source** into one IIFE (`sealx-sdk.js`). Building
from source keeps the page matched to whatever the working tree currently is.

## Prerequisites

1. **Build the extension** (once, and after extension changes):
   ```bash
   cd extension && npm ci && npm run build
   ```
2. **Load the extension**: `chrome://extensions` → enable *Developer mode* → *Load unpacked* →
   pick `extension/dist_chrome`.
3. **Build the page's SDK bundle**:
   ```bash
   npm run build:page-sdk        # or: node test/page/build-sdk.mjs
   ```

## Run

```bash
npm run serve:page              # or: node test/page/serve.mjs
```

Open <http://127.0.0.1:5187/>. Reload the page if you rebuilt the bundle.

## Walkthrough

Run the sections top to bottom. **Only Bind and Sign open the panel** (they carry
`sealx-component`); the other buttons are programmatic calls that must not open the panel.

| Step | Button | What it does |
| --- | --- | --- |
| 1 | **Check active** | `isSealxActive()` — confirms the extension is installed. |
| 1 | Check SealX / Check session | `checkSealx()` / `isSessionAvailable()`. |
| 2 | **initSealx** | Sets the account for a fresh random `userId` (no panel). |
| 2 | connectSealx | Establishes the session (`connectSealx(userId)`). |
| 3 | **Bind public key** | `bindSealx(userId)` — **opens the panel**; approve there; resolves with the public key. One-time per account. |
| 4 | **Sign** | `signBySealx(task, userId)` — **opens the panel**; approve; resolves `{ taskId, signature, signCount }`. |
| 4 | Batch sign ×3 | `signBySealx([t1,t2,t3], userId)` — returns an **async generator** yielding one payload per task. |
| 4 | Bind a foreign identity | Negative test: binds a *foreign* `userId`/host → the background rejects with `SESSION_MISMATCH` (`bind-guard.js`). |
| 5 | element location | `onLocateElement()` highlights the `data-key` field the panel asks for. |
| 1 | Listen panel-close | Toggles `onPanelClose(cb)`. |

When `signBySealx` opens the side panel, Chrome requires that the panel be openable only from a
real click; `sealx-component` is what supplies it. If you ever call Bind/Sign from code without a
gesture (e.g. `document.getElementById('btnBind').click()` still works — the click is a gesture —
but `bindSealx()` called directly from `app.js` at load time would be rejected), the panel silently
fails to open by design.

## The signing fixture

The editable payload in section 4 is a valid, signable EIP-712 task. The names used are identical
across four places, which is what makes the task sign **and** render **and** locate:

1. `message` keys,
2. the field `name`s in `types[primaryType]`,
3. the keys of `layout.keysMapStr`,
4. the panel's `data-key` attributes (mirrored in section 5).

`layout.template` is deliberately empty: the panel then falls back to its `DefaultTemplateRender`
(field cards built from `message` + `keysMapStr`), so the values are shown even though the empty
template does not carry a computed keccak `salt`. Authoring a real salted template is the
site-authoring job and is not required to exercise bind/sign.

**Addresses must be all-lowercase (or a *correct* EIP-55 checksum) and exactly 42 chars.** A
`address`-typed value that is not a valid address (e.g. a mixed-case string with the wrong
checksum) is treated as an **ENS name** by `signTypedData`; with no provider that throws
`UNSUPPORTED_OPERATION: cannot resolve ENS names without a provider`. All-lowercase needs no
checksum, so it can never trip that — use it in fixtures.

## Troubleshooting

- **"SealX extension not detected"** — the extension isn't loaded, or the page is on `file://`.
  Rebuild, reload the extension, and use the local server.
- **Bind/Sign button does nothing** — the extension content script isn't running on this page.
  Check `chrome://extensions` → the extension is enabled, and this page is `http://127.0.0.1`.
- **The red "SDK bundle not loaded" banner** — the page shows an in-page banner (never a browser
  alert) and disables the SDK buttons. Run `npm run build:page-sdk`, then press **Retry**.
- **The panel opens but shows nothing to approve** — the account/session isn't set: run
  `initSealx` then `connectSealx` first (section 2), and bind at least once (section 3).
- **Signature never returns** — approve in the panel and press the panel's **Sign** confirm; the
  page's `await signBySealx(...)` resolves only after the panel confirms.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | The page (all controls). |
| `app.js` | Page logic — SDK calls, fixture, logging. |
| `styles.css` | Styling. |
| `serve.mjs` | Local static server (`npm run serve:page`). |
| `build-sdk.mjs` | Bundles the SDK into `sealx-sdk.js` (`npm run build:page-sdk`). |
| `sealx-sdk.js` | **Generated** bundle (git-ignored). |
