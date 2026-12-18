import typescript from '@rollup/plugin-typescript';
import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import dts from 'rollup-plugin-dts';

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
            commonjs(),
            typescript({ tsconfig: './tsconfig.json' }),
        ],
        // Keep the sibling workspace packages EXTERNAL so the published sdk does NOT
        // bundle its own (stale) copy of sealx-core / sealx-message. They are declared
        // dependencies, so consumers install the real, current versions — and the sdk's
        // own output stays small. Bundling them previously embedded a snapshot built
        // against an OLD core (including its lodash bug) and a changed core never reached
        // the user. `lodash/template.js` is external for the same per-method reason as core.
        external: ['react', 'lodash/template.js', 'sealx-core', 'sealx-message'],
    },

    // 类型声明构建：输出 .d.ts
    {
        input: 'src/index.ts',
        output: {
            file: 'dist/index.d.ts',
            format: 'es',
        },
        plugins: [dts()],
    },
];
