# SealX landing page

Static, bilingual (EN/中文) landing page for the SealX browser extension. No build step —
plain HTML/CSS/JS, drop it on any static host.

## Files

| File                | Purpose                                                        |
| ------------------- | -------------------------------------------------------------- |
| `index.html`        | The page markup. Every translatable string carries `data-i18n`. |
| `styles.css`        | Design system. Mirrors the store-asset kit (Poppins, `#10b981`).|
| `i18n.js`           | EN / 中文 copy dictionaries.                                    |
| `app.js`            | Language toggle + copy-to-clipboard.                            |
| `assets/`           | Brand assets — see below.                                       |

### Brand assets (icon and wordmark are separate)

The logo is split into two independent SVGs so each sizes on its own, matching how
the store kit composes the brand mark:

| File                       | What it is                                             |
| -------------------------- | ------------------------------------------------------ |
| `sealx-icon.svg`           | The circular green "X" mark (gradient #00E0B0→#00BE78). |
| `sealx-wordmark.svg`       | The "SEAL**X**" wordmark (SEAL in ink, X in green).     |
| `sealx-logo-icon-48.png`   | Favicon.                                                |

Both are extracted from the product logo (`extension/src/assets/svg/sealx-logo.svg`).
The lockup is composed in markup as `<img class="brand-mark">` + `<img class="brand-word">`.

## Preview locally

```bash
cd site
python3 -m http.server 8777
# open http://localhost:8777
```

## Editing copy

1. Add the string to **both** `en` and `zh` in `i18n.js`.
2. Reference it from markup with `data-i18n="<key>"`.
3. A missing `zh` key falls back to `en`; a key missing from both renders the
   inline fallback text in `index.html`.

## Deploying to GitHub Pages

GitHub Pages branch deploys only allow `/` or `/docs` as the folder — not `/site`.
Pick one:

- **GitHub Actions (keeps the site in `site/`)** — add
  `.github/workflows/pages.yml` that uploads `site/` with `actions/upload-pages-artifact`
  (`path: site`) and deploys via `actions/deploy-pages`.
- **Branch deploy** — point Pages at `main` / `docs` and either move these files into
  `docs/` or add a `docs/index.html` that redirects here.

Site URL will be `https://<org>.github.io/sealx-signer/`.

## Relationship to the store assets

The scrolling screenshots, marquee tile (1400×560) and small tile (440×280) for the
Chrome Web Store listing live in a separate workdir (`sealx-store/`) and are generated
from the real extension UI. This page reuses the **same** design language and real
product fields so the public site and the store listing read as one product.
