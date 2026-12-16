import react from '@vitejs/plugin-react';
import path, { resolve } from 'path';
import { readFileSync } from 'node:fs';
import { ManifestV3Export } from '@crxjs/vite-plugin';
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv, BuildOptions } from 'vite';
import tsconfigPaths from 'vite-tsconfig-paths'
import { stripDevIcons, crxI18n } from './custom-vite-plugins';
import manifest from '../manifest/manifest.json';
import pkg from '../package.json';
import svgr from 'vite-plugin-svgr';



const isDev = process.env.__DEV__ === 'true';
// set this flag to true, if you want localization support
const localize = false;

// Hardened build env checks — PREVENT old users from becoming un-migratable.
//
// Threats this guards against:
//  • Missing current pepper in a release build → every user locked out.  (FAIL)
//  • Rotation configured (VERSION>=2) but legacy pepper == current pepper →
//    `hashPinLegacy` would look under the WRONG id, so users on the real old
//    pepper are never found/migrated → lockout.  (FAIL, even in dev)
//  • Malformed VERSION (not a positive integer) → unpredictable behaviour.  (FAIL)
// The legacy pepper is PUBLIC and has a source fallback (so migration can never
// break merely because the env var is absent), but supplying it lets the literal
// stay out of the bundle. SEALX_REQUIRE_SECRETS=1 (CI) enforces the current pepper.
const env = loadEnv(process.env.NODE_ENV ?? 'production', resolve(__dirname, '..'), 'VITE_');
const requireSecrets = process.env.SEALX_REQUIRE_SECRETS === '1';
const buildErrors: string[] = []

// 1) Current pepper must be present for a hardened/release build.
if (requireSecrets && !env.VITE_SEALX_KEY) {
    buildErrors.push(
        'VITE_SEALX_KEY is not set (SEALX_REQUIRE_SECRETS=1). Every user would be ' +
        'locked out — inject it via CI env/secrets.',
    )
}

// 2) Pepper version must be a positive integer if provided.
const versionRaw = env.VITE_SEALX_KEY_VERSION
if (versionRaw !== undefined && versionRaw !== '') {
    const v = Number(versionRaw)
    if (!Number.isInteger(v) || v < 1) {
        buildErrors.push(
            `VITE_SEALX_KEY_VERSION="${versionRaw}" is invalid; must be a positive integer (1 = no rotation).`,
        )
    }
}

// 3) Rotation safety: a configured legacy pepper MUST differ from the current one.
//    If they are equal while VERSION>=2, users who hold records under the genuine
//    OLD pepper are migrated against the wrong id → permanent lockout.
const rotationActive = Number(env.VITE_SEALX_KEY_VERSION) >= 2
if (
    rotationActive &&
    env.VITE_LEGACY_SEALX_KEY &&
    env.VITE_SEALX_KEY &&
    env.VITE_LEGACY_SEALX_KEY === env.VITE_SEALX_KEY
) {
    buildErrors.push(
        'Rotation is active (VITE_SEALX_KEY_VERSION>=2) but VITE_LEGACY_SEALX_KEY equals ' +
        'VITE_SEALX_KEY. Old-pepper records would never be found → lockout. Set the REAL old pepper.',
    )
}

// 4) Rotating the pepper REQUIRES declaring a version bump.
//    Record identity is SHA256(hashPin(userPin)) = SHA256(SHA256(userPin + SEALX_KEY)), so the
//    pepper is part of every stored record's id and PBKDF2 password. Setting VITE_SEALX_KEY to a
//    different value while VITE_SEALX_KEY_VERSION stays 1 means:
//      • old records are looked up under the new id and never found; and
//      • the hashPinLegacy fallback (state/index.ts) is gated behind version>=2, so it never runs.
//    Result: every existing user is silently locked out of a build that compiled fine. The public
//    legacy pepper (core/background/index.ts) is the only thing that can still locate their
//    records, so the pairing below is enforced rather than documented.
const legacyPepperFromSource = (() => {
    try {
        const src = readFileSync(resolve(__dirname, '../src/core/background/index.ts'), 'utf8');
        // const LEGACY_SEALX_KEY = import.meta.env.VITE_LEGACY_SEALX_KEY || '<literal>'
        const match = /const LEGACY_SEALX_KEY =[\s\S]*?\|\|\s*'([0-9a-fA-F]{32,})'/.exec(src);
        return match ? match[1] : '';
    } catch {
        return '';
    }
})();
const effectiveLegacy = env.VITE_LEGACY_SEALX_KEY || legacyPepperFromSource;
if (
    env.VITE_SEALX_KEY &&
    effectiveLegacy &&
    env.VITE_SEALX_KEY !== effectiveLegacy &&
    Number(env.VITE_SEALX_KEY_VERSION ?? 1) < 2
) {
    buildErrors.push(
        'VITE_SEALX_KEY differs from the legacy pepper but VITE_SEALX_KEY_VERSION is < 2. ' +
        'Existing records (id = SHA256(SHA256(pin + legacy pepper))) would not be found and the ' +
        'hashPinLegacy fallback stays disabled → all users locked out. Either keep VITE_SEALX_KEY ' +
        'equal to the legacy pepper (no rotation), or set VITE_SEALX_KEY_VERSION=2 together with ' +
        'VITE_LEGACY_SEALX_KEY=<the real old pepper>.',
    )
}

if (buildErrors.length) {
    throw new Error('[build] refusing to build — unsafe key configuration:\n  - ' + buildErrors.join('\n  - '))
}

// Non-fatal advisories.
if (rotationActive && !env.VITE_LEGACY_SEALX_KEY) {
    console.warn(
        '[build] Pepper rotation active (VITE_SEALX_KEY_VERSION>=2) but VITE_LEGACY_SEALX_KEY is not ' +
        'set; the public legacy-pepper fallback will be bundled (migration still works). Set it from a ' +
        'secret to keep the literal out of the bundle.',
    )
}
if (!rotationActive && versionRaw === undefined && requireSecrets) {
    console.warn(
        '[build] VITE_SEALX_KEY_VERSION is not set; assuming 1 (no pepper rotation). ' +
        'Set the repo variable to 2 once you rotate the pepper.',
    )
}

// Public key for Chrome extension (from extension.pem)
// This ensures a fixed extension ID during development
const extensionKey = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqOMn0GPvx3IYpHGK+Hf0YatEjrfEspIbAl0UP+C64uHch+2E9tskudfTsa+58mQjNwztIDHPQCXfpl0d0/rXFtZL4BBU7H4Z3/KSrxCSLwocDeoLIzjrlcErb1xPQ9a0oK8mFnObl+/qFLH1RVcLGCSViJZerDmR2kiJrK2pdn/rVvmCiNVYWECAguQXjeetZ5HdoLp73V3mFtgtS/BUN+iY+9YDaxyOWvw7TAZMk+ntRm1wm78YnyDo4q9bp2MQdzbbGqLE2YAcEPp15PqKkYSRDB1s+tFMqNmCZlxyXOau+wy+x9Vxw4qUDjKDnPtjy/J2ib3EVH+qzQhYX+kf/wIDAQAB';
// const clientId = isDev ? "978435840566-nldvgmusenvfde6oacj076u28829fa6q.apps.googleusercontent.com" : '978435840566-lvcqv4m845l01lv9oj79k3gphdv24dc2.apps.googleusercontent.com';
const clientId = isDev ? "978435840566-nldvgmusenvfde6oacj076u28829fa6q.apps.googleusercontent.com" : '978435840566-lvcqv4m845l01lv9oj79k3gphdv24dc2.apps.googleusercontent.com';
manifest.oauth2.client_id = clientId;
export const baseManifest = {
    ...manifest,
    version: pkg.version,
    ...(localize ? {
        name: '__MSG_extName__',
        description: '__MSG_extDescription__',
        default_locale: 'en'
    } : {}),
    ...(isDev ? { key: extensionKey } : {})
} as ManifestV3Export

export const baseBuildOptions: BuildOptions = {
    sourcemap: isDev,
    emptyOutDir: !isDev
}

export default defineConfig({
    plugins: [
        svgr(),
        tailwindcss(),
        tsconfigPaths({
            projects: [resolve(__dirname, '../tsconfig.app.json')],
            ignoreConfigErrors: true
        }),
        react(),
        stripDevIcons(isDev),
        crxI18n({ localize, src: '../src/locales' }),
    ],
    publicDir: resolve(__dirname, 'public'),
    resolve: {
        extensions: ['.ts', '.js', '.d.ts', '.tsx'],
        alias: {
            'sealx-core': path.resolve(__dirname, '../../packages/sealx-core/src'),
            'sealx-message': path.resolve(__dirname, '../../packages/sealx-message/src'),
            'sealx-sdk': path.resolve(__dirname, '../../packages/sealx-sdk/src'),
            'crypto-js': path.resolve(__dirname, '../node_modules', 'crypto-js'),
            ethers: path.resolve(__dirname, '../node_modules', 'ethers'),
            lodash: path.resolve(__dirname, '../node_modules', 'lodash'),
            'webextension-polyfill': path.resolve(__dirname, '../node_modules', 'webextension-polyfill'),
            buffer: path.resolve(__dirname, '../node_modules', 'buffer')
        },
    },
    define: {
        global: {},
        Buffer: 'buffer.Buffer',
    },
    build: {
        rollupOptions: {
            input: {
                popup: path.resolve(__dirname, '../src/entries/popup/index.html'),
                sandbox: path.resolve(__dirname, '../src/entries/sandbox/index.html'),
                web: path.resolve(__dirname, '../src/entries/web/index.html'),
            },
            output: {
                entryFileNames: '[name].js',
            }
        }
    }
});
