import typescript from '@rollup/plugin-typescript';
import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';

export default [
    // JS 构建：输出 .mjs 和 .cjs
    {
        input: 'src/index.ts',
        output: [
            {
                dir: 'dist',
                format: 'esm',
                sourcemap: true,
                preserveModules: true,
                preserveModulesRoot: 'src',
                entryFileNames: '[name].mjs',
            },
            {
                dir: 'dist',
                format: 'cjs',
                sourcemap: true,
                entryFileNames: '[name].cjs',
            },
        ],
        plugins: [
            resolve(),
            commonjs({
                transformMixedEsModules: true,
            }),
            typescript({
                tsconfig: './tsconfig.json',
                declaration: true,
                declarationDir: 'dist',
                declarationMap: true,
            }),
        ],
        // `lodash/template.js` (imported with its real path, see src/types/lodash-submodules.d.ts)
        // stays external so only THAT one per-method module is required at runtime — never the
        // whole lodash. Everything else is bundled.
        external: ['react', 'lodash/template.js', 'ethers', 'crypto-js', 'webextension-polyfill'],
    },
];
