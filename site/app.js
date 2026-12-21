/* Landing-page behaviour: language toggle + copy-to-clipboard.
   Deliberately tiny — no framework, no build step. */
(function () {
  var dict = window.SEALX_I18N || { en: {}, zh: {} };
  var STORAGE_KEY = 'sealx-lang';
  var current = 'en';

  function preferInitialLang() {
    var stored = null;
    try { stored = localStorage.getItem(STORAGE_KEY); } catch (e) { /* private mode */ }
    if (stored === 'en' || stored === 'zh') return stored;
    return (navigator.language || '').toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en';
  }

  function apply(lang) {
    current = lang;
    var strings = dict[lang] || dict.en;
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';

    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      var key = el.getAttribute('data-i18n');
      var value = strings[key] != null ? strings[key] : (dict.en[key] || '');
      if (value) el.textContent = value;
    });

    document.querySelectorAll('.lang-toggle button').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-lang') === lang);
    });

    try { localStorage.setItem(STORAGE_KEY, lang); } catch (e) { /* ignore */ }
  }

  document.querySelectorAll('.lang-toggle button').forEach(function (btn) {
    btn.addEventListener('click', function () {
      apply(btn.getAttribute('data-lang'));
    });
  });

  // Copy buttons: data-copy="sdk" copies the text of #sdk-code.
  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var target = document.getElementById(btn.getAttribute('data-copy') + '-code');
      if (!target) return;
      var text = target.innerText;
      var done = function () {
        var label = btn.textContent;
        btn.textContent = current === 'zh' ? '已复制' : 'Copied';
        setTimeout(function () { btn.textContent = label; }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, done);
      } else {
        var ta = document.createElement('textarea');
        ta.value = text; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); } catch (e) { /* ignore */ }
        document.body.removeChild(ta); done();
      }
    });
  });

  apply(preferInitialLang());
})();
