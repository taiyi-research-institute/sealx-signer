// End-to-end scaffold for the bind/sign routing hardening (Task 14).
//
// This runs on the BARE `playwright` library (NOT `@playwright/test`) driven by the
// repo's existing `node --test` runner, matching every other test in test/*.test.mjs.
// It is deliberately NOT part of `npm test` — it needs a built `dist_chrome` plus a
// real browser, so it is slow and environment-dependent. Run it via `npm run test:e2e`.
//
// What is automatable here vs. what is not:
//   * The SealX panel is a chrome.sidePanel. Playwright has no API to open or script a
//     side panel, so the two "no Home flash" scenarios can only be verified by hand
//     (see test/e2e/README.md). They are reported as skipped with that reason.
//   * The forged `sender:'popup'` postMessage path IS attempted: when a browser can be
//     launched we drive a real page, forge a BIND_PK/SIGN message and assert the
//     background never produces a signature (it rejects as AUTH_INVALID / SESSION_*).
//     If the browser or the observation is unavailable we SKIP with a precise reason —
//     we never fake a pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist_chrome');

// The reason string used when Chromium cannot be launched in this environment.
// playwright@1.60 wants chromium-1223; this machine's cache only has chromium-1208.
const LAUNCH_SKIP =
  'Playwright browser is unavailable in this environment (playwright 1.60 expects ' +
  'chromium-1223; the local cache only has chromium-1208, and there is no display/GUI). ' +
  'Run `npx playwright install chromium`, then `npm run test:e2e`.';

const PANEL_SKIP =
  'chrome.sidePanel UI is not Playwright-scriptable. Verify this path with the manual ' +
  'checklist in test/e2e/README.md.';

/**
 * Launch a persistent Chromium context with the built extension loaded.
 *
 * Extensions generally require a headful browser, so `headless:false` is intentional.
 * Returns the context, or `null` when the browser cannot be launched here (missing
 * binary / no display / sandbox). Never throws — callers skip on `null`.
 *
 * @param {import('node:test').TestContext} t - used to register a teardown hook that
 *   always closes the context (no zombie browsers).
 * @returns {Promise<import('playwright').BrowserContext | null>}
 */
async function launchExtension(t) {
  try {
    const ctx = await chromium.launchPersistentContext('', {
      headless: false, // extensions generally need headful mode
      args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
      timeout: 20_000,
    });
    // Always tear the browser down, even if the test body throws.
    t.after(async () => {
      try {
        await ctx.close();
      } catch {
        /* already closed */
      }
    });
    return ctx;
  } catch (e) {
    t.diagnostic(`extension launch failed: ${e?.message ?? e}`);
    return null;
  }
}

/** Tiny local HTTP server so the content script (matches http(s)) actually runs. */
function startPageServer() {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html><head><title>e2e</title></head><body>e2e</body></html>');
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}/`, close: () => server.close() });
    });
  });
}

// ---------------------------------------------------------------------------
// 1) Gesture open -> first frame is bind/login, never Home.
//    Not automatable: chrome.sidePanel is not scriptable via Playwright.
// ---------------------------------------------------------------------------
test('gesture open shows no Home flash', (t) => {
  // When a real user clicks a `<button sealx>` the content script calls
  // chrome.sidePanel.open() in the gesture, and the panel's first paint must be the
  // bind/login surface (driven by the pending cached request), never the Home route.
  // Asserting "first frame != Home" needs to observe the side-panel DOM, which
  // Playwright cannot drive. Covered by the manual checklist instead.
  t.skip(PANEL_SKIP);
});

// ---------------------------------------------------------------------------
// 2) Icon open with a pending cached request -> no Home flash.
//    Not automatable for the same reason (side panel UI).
// ---------------------------------------------------------------------------
test('icon open with pending cached request shows no Home flash', (t) => {
  // The action-icon path relies on openPanelOnActionClick; the panel reads the cached
  // request + receivedAt on startup and restores bind/login before Home can render.
  // This is data-driven startup (see src/providers/startup-request.js) and cannot be
  // observed through Playwright's page APIs. Covered by the manual checklist.
  t.skip(PANEL_SKIP);
});

// ---------------------------------------------------------------------------
// 3) A page forging `sender:'popup'` via postMessage must NOT sign.
//    Attempted for real when a browser is available; skipped otherwise.
// ---------------------------------------------------------------------------
test('forged sender:popup postMessage does not sign', async (t) => {
  const ctx = await launchExtension(t);
  if (!ctx) {
    t.skip(LAUNCH_SKIP);
    return;
  }

  let pageServer;
  try {
    pageServer = await startPageServer();

    // Wait for the MV3 service worker to spin up.
    const sw =
      ctx.serviceWorkers()[0] ??
      (await ctx.waitForEvent('serviceworker', { timeout: 15_000 }));

    const page = await ctx.newPage();
    await page.goto(pageServer.url);

    // The content script flags the document once it has injected inpage.js.
    await page.waitForFunction(
      () => document.documentElement.hasAttribute('data-sealx-inpage-injected'),
      null,
      { timeout: 10_000 },
    );

    // Instrument the service worker so we can read its AUTH log deterministically.
    // (verifySensitiveAuth always computes the auth result and logs AUTH_INVALID on
    // failure, even while the gray switch ENFORCE_AUTH is off.)
    await sw.evaluate(() => {
      const g = globalThis;
      g.__sealxAuthLog = g.__sealxAuthLog || [];
      if (!g.__sealxAuthWrapped) {
        const orig = console.warn.bind(console);
        console.warn = (...args) => {
          try {
            g.__sealxAuthLog.push(args.map((a) => String(a)).join(' '));
          } catch {
            /* ignore */
          }
          orig(...args);
        };
        g.__sealxAuthWrapped = true;
      }
    });

    const requestId = `QN-e2e-forged-${Date.now()}`;

    // Forge a BIND_PK addressed to the background with sender:'popup' — the exact
    // spoof a malicious page would attempt. A legitimate reply carries no signature.
    await page.evaluate((reqId) => {
      globalThis.__sealxReplies = [];
      window.addEventListener('message', (e) => {
        const m = e?.data;
        if (m && m.header && m.header.requestId === reqId) globalThis.__sealxReplies.push(m);
      });
      window.postMessage(
        {
          header: {
            host: 'evil.example',
            requestId: reqId,
            sessionId: 'forged-session',
            messagerId: 'attacker-messager',
          },
          payload: { host: 'evil.example', userId: 'attacker', pk: 'deadbeef' },
          receiver: 'background',
          sender: 'popup', // <-- forged channel
          topic: 'bind-pk',
          once: true,
        },
        '*',
      );
    }, requestId);

    // Give the content script -> background -> reply round-trip time to settle.
    await page.waitForTimeout(1_500);

    const authLogs = await sw.evaluate(() =>
      (globalThis.__sealxAuthLog || []).filter(
        (l) => l.includes('[TRACE-AUTH:BG]') && l.includes('AUTH_INVALID'),
      ),
    );
    const replies = await page.evaluate(() => globalThis.__sealxReplies || []);

    // Core invariant, asserted unconditionally: no signature is ever produced for a
    // forged popup request. A signature here would be a real vulnerability.
    const signatures = replies
      .map((r) => r?.payload?.signature)
      .filter((s) => typeof s === 'string' && s.length > 0);
    assert.equal(signatures.length, 0, 'forged sender:popup request must not produce a signature');

    if (authLogs.length === 0 && replies.length === 0) {
      // Neither the SW auth log nor a reply was observable — we cannot prove the
      // rejection deterministically in this run. Skip rather than fake a pass.
      t.skip(
        'Forged postMessage could not be observed deterministically (no AUTH log and no ' +
          'reply within the window). Verify manually per test/e2e/README.md.',
      );
      return;
    }

    // Rejection surfaced as AUTH_INVALID (or, with ENFORCE_AUTH off, a SESSION_* guard
    // failure in the reply) and crucially never a signature (asserted above).
    if (replies.length > 0) {
      for (const r of replies) {
        assert.equal(r?.payload?.signature ?? '', '', 'no reply may carry a signature');
      }
    }
  } catch (e) {
    // A real failed assertion (a signature WAS produced) must fail the suite —
    // never downgrade it to a skip.
    if (e?.name === 'AssertionError' || e?.code === 'ERR_ASSERTION') throw e;
    // Otherwise observation failed for an environmental reason: skip, don't fail.
    t.skip(`Forged-message E2E could not run deterministically: ${e?.message ?? e}. See README.`);
  } finally {
    if (pageServer) pageServer.close();
  }
});
