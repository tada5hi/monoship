import { defineConfig } from 'tsdown';

export default defineConfig([
    {
        entry: { index: 'src/index.ts' },
        format: 'esm',
        dts: {
            // ESLint still needs TypeScript 6 under the unaliased package name.
            generator: 'tsgo',
            tsgo: { moduleUrl: import.meta.resolve('@typescript/native') },
        },
        sourcemap: true,
    },
    {
        entry: { cli: 'src/cli.ts' },
        format: 'esm',
    },
]);
