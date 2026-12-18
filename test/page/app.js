// SealX SDK bind/sign test page — complete, working harness.
//
// The SDK is loaded as a self-contained bundle from ./sealx-sdk.js (built by build-sdk.mjs),
// which exposes every export on `window.SealX`. In production you would `import { ... } from
// 'sealx-sdk'`; the API used here is identical.
//
// Only two buttons carry the `sealx-component` attribute (Bind, Sign): that boolean attribute is
// how the SDK's gesture bridge gets a real user click to call chrome.sidePanel.open(). A programmatic
// call to the SDK from a non-gesture context CANNOT open the panel — the browser rejects it.
(function () {
  const $ = (id) => document.getElementById(id);
  const logEl = $('log');

  function log(msg, kind = '') {
    const line = document.createElement('div');
    line.className = 'line';
    const t = new Date().toLocaleTimeString();
    line.innerHTML = `<span class="t">${t}</span><span class="${kind}">${escapeHtml(String(msg))}</span>`;
    logEl.prepend(line);
  }
  function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // ---- toasts ----------------------------------------------------------------
  // Never a native alert(): a browser dialog is modal, ugly, and unfalsifiable once dismissed.
  // These stack in a corner, persist when they carry an error, auto-dismiss otherwise, and the
  // message goes in via textContent — no HTML interpolation.
  function toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    const text = document.createElement('span');
    text.className = 'msg';
    text.textContent = msg;
    const x = document.createElement('button');
    x.className = 'x';
    x.type = 'button';
    x.setAttribute('aria-label', 'Dismiss');
    x.textContent = '✕';
    let timer = null;
    const dismiss = () => {
      if (timer) clearTimeout(timer);
      el.classList.add('out');
      setTimeout(() => el.remove(), 240);
    };
    x.addEventListener('click', dismiss);
    el.append(text, x);
    $('toasts').appendChild(el);
    if (kind !== 'err') timer = setTimeout(dismiss, kind === 'ok' ? 4000 : 7000);
    return el;
  }

  // ---- SDK presence ----------------------------------------------------------
  // sealx-sdk.js is generated (git-ignored). If it is missing, say exactly what to run and how to
  // recover — do not die behind a modal.
  const SDK = window.SealX;
  if (!SDK) {
    $('sdkMissing').hidden = false;
    $('btnRetrySdk').addEventListener('click', () => location.reload());
    $('btnClearLog').addEventListener('click', () => { logEl.innerHTML = ''; });
    for (const id of ['btnActive', 'btnSealx', 'btnSession', 'btnPanelClose', 'btnInit', 'btnConnect',
      'btnClose', 'btnBind', 'btnSign', 'btnBatch', 'btnSignNoUser']) {
      const b = $(id);
      if (b) {
        b.disabled = true;
        b.title = 'SealX SDK bundle not loaded — run npm run build:page-sdk';
      }
    }
    log('page ready, but sealx-sdk.js did not load', 'err');
    toast('SDK bundle missing — run `npm run build:page-sdk` in the repo root, then press Retry.', 'err');
    return;
  }

  const {
    initSealx, connectSealx, bindSealx, signBySealx, closeSealx,
    isSealxActive, isSessionAvailable, checkSealx,
    onLocateElement, registerLocatableKeys, onPanelClose,
  } = SDK;

  // ---- state ----------------------------------------------------------------
  // A fresh userId per page load keeps each run a clean account (mirrors the SDK demo intent).
  const userId = `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  $('userId').textContent = userId;

  function setStatus(msg) { $('status').textContent = msg; log(msg); }
  function showOut(el, text, ok) {
    el.hidden = false;
    el.className = 'out ' + (ok ? 'ok' : 'err');
    el.textContent = text;
  }
  function fail(where, e) {
    const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    setStatus(`${where} failed — ${msg}`);
    log(`${where} error: ${msg}`, 'err');
    toast(`${where} failed — ${msg}`, 'err');
    console.error(where, e);
  }

  // ---- EIP-712 fixture ------------------------------------------------------
  // A valid, signable EIP-712 task. NOTE the keys of `message`, the field names in
  // `types[primaryType]`, the keys of `keysMapStr`, and the page's data-keys below are ALL the
  // same normalized names — that is what makes the task sign successfully AND render AND locate.
  //
  // `layout.template` is intentionally empty: the panel then falls back to its DefaultTemplateRender
  // (field cards built from `message` + `keysMapStr`), so the real values are shown even though our
  // empty template does not carry a computed keccak `salt`. (Building a salted template is the
  // site-authoring job; it is not needed to exercise bind/sign.)
  const DOMAIN = {
    name: 'SealX Test DApp',
    version: '1',
    chainId: 1,
    // Addresses are written LOWERCASE on purpose. `signTypedData` rejects a mixed-case address
    // whose EIP-55 checksum is wrong by treating it as an ENS name and trying to resolve it
    // (with no provider that throws UNSUPPORTED_OPERATION: "cannot resolve ENS names …").
    // All-lowercase is always a valid address and needs no checksum, so it cannot trip that.
    verifyingContract: '0xdac17f958d2ee523a2206206994597c13d831ec7',
    salt: '',
  };
  const TYPES = {
    Transfer: [
      { name: 'taskId', type: 'string' },
      { name: 'command', type: 'string' },
      { name: 'from', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'string' },
      { name: 'token', type: 'string' },
      { name: 'network', type: 'string' },
      { name: 'contract', type: 'address' },
    ],
  };
  const KEYMAP = {
    taskId: { originKey: 'taskId', originType: 'value' },
    command: { originKey: 'command', originType: 'value' },
    from: { originKey: 'from', originType: 'value' },
    to: { originKey: 'to', originType: 'value' },
    amount: { originKey: 'amount', originType: 'value' },
    token: { originKey: 'token', originType: 'value' },
    network: { originKey: 'network', originType: 'value' },
    contract: { originKey: 'contract', originType: 'value' },
  };

  function makeTask(taskId) {
    return {
      taskId,
      taskType: 'eip712',
      command: 'transfer',
      validUntilTime: Date.now() + 60 * 60 * 1000, // ms timestamp, +1h (task-render counts down from it)
      signContent: {
        domain: { ...DOMAIN },
        primaryType: 'Transfer',
        types: JSON.parse(JSON.stringify(TYPES)),
        message: {
          taskId,
          command: 'transfer',
          from: '0x71c765df7c2f7bf0f61f6d9c1d5d5c9a3b2f1e0d',
          to: '0x89a4238c1ab4c9d8f6e2f1a0c3b5d7e9f2a1c3b5',
          amount: '50000.00',
          token: 'USDT',
          network: 'Ethereum Mainnet',
          contract: '0xdac17f958d2ee523a2206206994597c13d831ec7',
        },
        layout: { keysMapStr: JSON.stringify(KEYMAP), template: '' },
      },
    };
  }

  // Prefill the editable payload with one task, pretty-printed.
  $('payload').value = JSON.stringify(makeTask(`TRX-${Date.now()}`), null, 2);

  // ---- locatable values (panel can highlight these by data-key) -------------
  const LOCATABLE = [
    ['command', 'transfer'],
    ['taskId', 'TRX-…'],
    ['from', '0x71c7…f1e0d'],
    ['to', '0x89a4…c3b5'],
    ['amount', '50000.00'],
    ['token', 'USDT'],
    ['network', 'Ethereum Mainnet'],
  ];
  const kv = $('locatables');
  for (const [key, value] of LOCATABLE) {
    kv.insertAdjacentHTML(
      'beforeend',
      `<span class="k">${key}</span><span class="v"><span data-key="${key}">${value}</span></span>`,
    );
  }
  registerLocatableKeys(LOCATABLE.map(([k]) => k));
  onLocateElement(); // default locator: [data-key="<key>"]; highlights + scrolls automatically

  // ---- panel-close subscription (opt-in) -----------------------------------
  let offPanelClose = null;
  $('btnPanelClose').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const on = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(on));
    btn.textContent = `Listen panel-close: ${on ? 'on' : 'off'}`;
    if (on) {
      offPanelClose = onPanelClose(() => { setStatus('Panel closed'); log('onPanelClose fired', 'ok'); });
    } else if (offPanelClose) {
      offPanelClose(); offPanelClose = null;
    }
  });

  // ---- buttons --------------------------------------------------------------
  $('btnClearLog').addEventListener('click', () => { logEl.innerHTML = ''; });

  $('btnActive').addEventListener('click', async () => {
    setStatus('Checking extension…');
    try {
      const active = await isSealxActive();
      document.getElementById('notActive').hidden = active;
      setStatus(`isSealxActive → ${active}`);
      log(`isSealxActive: ${active}`, active ? 'ok' : 'err');
    } catch (e) { fail('isSealxActive', e); }
  });

  $('btnSealx').addEventListener('click', async () => {
    setStatus('checkSealx…');
    try {
      const r = await checkSealx();
      setStatus(`checkSealx → ${r || 'null (not initialized)'}`);
      log(`checkSealx: ${r || 'null'}`, r ? 'ok' : '');
    } catch (e) { fail('checkSealx', e); }
  });

  $('btnSession').addEventListener('click', () => {
    try {
      const has = isSessionAvailable();
      setStatus(`isSessionAvailable → ${has}`);
      log(`isSessionAvailable: ${has}`, has ? 'ok' : '');
    } catch (e) { fail('isSessionAvailable', e); }
  });

  $('btnInit').addEventListener('click', async () => {
    setStatus('initSealx…');
    try { await initSealx(userId); setStatus(`initSealx ok (userId=${userId})`); log('initSealx ok', 'ok'); }
    catch (e) { fail('initSealx', e); }
  });

  $('btnConnect').addEventListener('click', async () => {
    setStatus('connectSealx…');
    try { await connectSealx(userId); setStatus('connectSealx ok'); log('connectSealx ok', 'ok'); }
    catch (e) { fail('connectSealx', e); }
  });

  $('btnClose').addEventListener('click', async () => {
    setStatus('closeSealx…');
    try { await closeSealx(); setStatus('closeSealx ok'); log('closeSealx ok', 'ok'); }
    catch (e) { fail('closeSealx', e); }
  });

  // Bind — gesture attribute present, so the click opens the side panel.
  $('btnBind').addEventListener('click', async () => {
    const out = $('bindOut');
    setStatus('bindSealx… (approve in the panel)');
    try {
      const pk = await bindSealx(userId);
      showOut(out, pk, true);
      setStatus(`bindSealx → ${String(pk).slice(0, 24)}…`);
      log('bindSealx ok', 'ok');
      toast('Public key bound', 'ok');
    } catch (e) { showOut(out, String(e), false); fail('bindSealx', e); }
  });

  // Single sign — reads the editable payload.
  $('btnSign').addEventListener('click', async () => {
    const out = $('signOut');
    try {
      const task = JSON.parse($('payload').value);
      task.taskId = `TRX-${Date.now()}`;        // fresh id per run
      task.validUntilTime = Date.now() + 60 * 60 * 1000;
      if (task.signContent && task.signContent.message) task.signContent.message.taskId = task.taskId;
      setStatus('signBySealx… (approve in the panel)');
      log('signBySealx task: ' + task.taskId);
      const res = await signBySealx(task, userId);
      const sig = (res && (res.signature || (res.result && res.result.signature))) || '';
      showOut(out, JSON.stringify(res, null, 2), !!sig);
      setStatus(sig ? `signed: ${sig.slice(0, 24)}…` : 'no signature returned');
      log(sig ? 'signBySealx ok' : 'signBySealx returned no signature', sig ? 'ok' : 'err');
      toast(sig ? 'Signed — signature returned' : 'No signature returned', sig ? 'ok' : 'err');
    } catch (e) { showOut(out, String(e), false); fail('signBySealx', e); }
  });

  // Batch sign — array form returns an async generator yielding one payload per task.
  $('btnBatch').addEventListener('click', async () => {
    const out = $('signOut');
    try {
      const base = JSON.parse($('payload').value);
      const tasks = [0, 1, 2].map((i) => {
        const t = JSON.parse(JSON.stringify(base));
        t.taskId = `TRX-B${Date.now()}-${i}`;
        t.validUntilTime = Date.now() + 60 * 60 * 1000;
        if (t.signContent && t.signContent.message) t.signContent.message.taskId = t.taskId;
        return t;
      });
      setStatus('batch signBySealx… (approve in the panel)');
      const gen = await signBySealx(tasks, userId);
      const results = [];
      for await (const payload of gen) results.push(payload);
      showOut(out, JSON.stringify(results, null, 2), results.length > 0);
      setStatus(`batch → ${results.length} results`);
      log(`batch sign ok (${results.length} results)`, 'ok');
      toast(`Batch signed — ${results.length} results`, 'ok');
    } catch (e) { showOut(out, String(e), false); fail('batch signBySealx', e); }
  });

  // Negative test: bind a DIFFERENT identity than the live session → background rejects with
  // SESSION_MISMATCH (see the branch's bind-guard hardening). Proves the guard is wired.
  $('btnSignNoUser').addEventListener('click', async () => {
    const out = $('signOut');
    setStatus('bindSealx for a foreign userId (expect SESSION_MISMATCH / SESSION_EXPIRED)…');
    try {
      await bindSealx('someone-else@evil.example');
      showOut(out, 'UNEXPECTED: bind succeeded for a foreign identity', false);
      log('cross-identity bind UNEXPECTEDLY succeeded', 'err');
    } catch (e) {
      showOut(out, `Rejected as expected:\n${e}`, true);
      log('cross-identity bind rejected (expected)', 'ok');
    }
    setStatus(`cross-identity test done — re-run initSealx to restore userId=${userId}`);
  });

  // ---- init -----------------------------------------------------------------
  log('page ready; click "Check active" first');
})();
