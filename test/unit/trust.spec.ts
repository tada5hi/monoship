/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import { describe, expect, it } from 'vitest';
import {
    MemoryFileSystem,
    MemoryNpmCli,
    NpmCliError,
} from '../../src/core/index.ts';
import { trust } from '../../src/trust/index.ts';
import type { TrustOptions } from '../../src/types.ts';

const NOW = new Date('2026-12-01T00:00:00.000Z');

function createFiles(extra: Record<string, string> = {}) {
    return new MemoryFileSystem({
        '/p/package.json': JSON.stringify({
            name: 'root',
            private: true,
            workspaces: ['packages/*'],
        }),
        '/p/packages/a/package.json': JSON.stringify({ name: 'a', version: '1.0.0' }),
        '/p/packages/b/package.json': JSON.stringify({ name: 'b', version: '1.0.0' }),
        '/p/packages/c/package.json': JSON.stringify({ name: 'c', version: '1.0.0' }),
        '/p/packages/priv/package.json': JSON.stringify({
            name: 'priv',
            version: '1.0.0',
            private: true,
        }),
        '/p/.github/workflows/release.yml': 'run: npx monoship',
        ...extra,
    });
}

function setup(
    npmCli: MemoryNpmCli,
    options: TrustOptions = {},
    files: MemoryFileSystem = createFiles(),
) {
    const sleeps: number[] = [];
    let clock = NOW.getTime();

    return {
        sleeps,
        run: () => trust({
            cwd: '/p',
            fileSystem: files,
            npmCli,
            gitRemoteFn: async () => 'git@github.com:o/r.git',
            sleep: async (ms) => {
                sleeps.push(ms);
                clock += ms;
            },
            now: () => new Date(clock),
            ...options,
        }),
    };
}

const writes = (npmCli: MemoryNpmCli) => npmCli.calls
    .filter((c) => c.method === 'stagePublish' || c.method === 'trustGithub');

describe('trust', () => {
    it('should stage and trust a missing package and skip an existing one', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                b: ['1.0.0'],
                c: ['1.0.0'],
            },
            oidcPublished: ['b', 'c'],
        });
        const report = await setup(npmCli).run();

        expect(report.repository).toBe('o/r');
        expect(report.workflow).toBe('release.yml');
        expect(report.results).toEqual([
            { name: 'a', action: 'staged+trusted' },
            {
                name: 'b',
                action: 'skipped',
                reason: 'already publishes via trusted publishing',
            },
            {
                name: 'c',
                action: 'skipped',
                reason: 'already publishes via trusted publishing',
            },
        ]);
        expect(report.expiresAt).toEqual(new Date(NOW.getTime() + 48 * 3600 * 1000));

        const w = writes(npmCli);

        expect(w.map((c) => `${c.method}:${c.name}`)).toEqual(['stagePublish:a', 'trustGithub:a']);
        expect(w[0].stub?.manifest.version).toBe('0.0.0-placeholder');
        expect(w[1].options).toEqual({
            repository: 'o/r',
            workflow: 'release.yml',
            registry: 'https://registry.npmjs.org/',
        });
    });

    it('should report expiry from the first successful trust', async () => {
        const npmCli = new MemoryNpmCli({ packages: { c: ['1.0.0'] }, oidcPublished: ['c'] });
        const report = await setup(npmCli).run();

        // a is trusted at NOW, b two seconds later; the earlier config expires first.
        expect(report.expiresAt).toEqual(new Date(NOW.getTime() + 48 * 3600 * 1000));
    });

    it('should reject a non-positive stage wait interval', async () => {
        await expect(setup(new MemoryNpmCli(), { stageWaitIntervalMs: 0 }).run())
            .rejects.toThrow(/stageWaitIntervalMs must be > 0/);
    });

    it('should stage all packages before trusting and sleep between trusts', async () => {
        const npmCli = new MemoryNpmCli({ packages: { c: ['1.0.0'] }, oidcPublished: ['c'] });
        const { run, sleeps } = setup(npmCli);

        await run();

        expect(writes(npmCli).map((c) => `${c.method}:${c.name}`)).toEqual([
            'stagePublish:a',
            'stagePublish:b',
            'trustGithub:a',
            'trustGithub:b',
        ]);
        expect(sleeps.filter((ms) => ms === 2000)).toHaveLength(1);
    });

    it('should trust an existing package published with a token without --package', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                a: ['1.0.0'],
                b: ['1.0.0'],
                c: ['1.0.0'],
            },
            oidcPublished: ['c'],
        });
        const report = await setup(npmCli).run();

        expect(report.results).toEqual([
            { name: 'a', action: 'trusted' },
            { name: 'b', action: 'trusted' },
            {
                name: 'c',
                action: 'skipped',
                reason: 'already publishes via trusted publishing',
            },
        ]);
        expect(npmCli.calls.some((c) => c.method === 'stagePublish')).toBe(false);
    });

    it('should trust an existing package listed in packages', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                a: ['1.0.0'],
                b: ['1.0.0'],
                c: ['1.0.0'],
            },
        });
        const report = await setup(npmCli, { packages: ['b'] }).run();

        expect(report.results.find((r) => r.name === 'b')?.action).toBe('trusted');
        expect(npmCli.calls.some((c) => c.method === 'stagePublish')).toBe(false);
    });

    it('should skip a package that only has the stage placeholder', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                a: ['0.0.0-stage'],
                b: ['1.0.0'],
                c: ['1.0.0'],
            },
            oidcPublished: ['b', 'c'],
        });
        const report = await setup(npmCli).run();

        expect(report.results[0]).toEqual({
            name: 'a',
            action: 'skipped',
            reason: 'placeholder exists (use --package to configure)',
        });
        expect(writes(npmCli)).toHaveLength(0);
    });

    it('should trust a placeholder-only package listed in packages', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                a: ['0.0.0-stage'],
                b: ['1.0.0'],
                c: ['1.0.0'],
            },
            oidcPublished: ['b', 'c'],
        });
        const report = await setup(npmCli, { packages: ['a'] }).run();

        expect(report.results[0]).toEqual({ name: 'a', action: 'trusted' });
    });

    it('should never report private packages', async () => {
        const report = await setup(new MemoryNpmCli()).run();

        expect(report.results.map((r) => r.name)).toEqual(['a', 'b', 'c']);
    });

    it('should plan without writing on dryRun', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                b: ['1.0.0'],
                c: ['0.0.0-stage'],
            },
            oidcPublished: ['b'],
        });
        const report = await setup(npmCli, { dryRun: true }).run();

        expect(report.dryRun).toBe(true);
        expect(report.results.map((r) => r.action)).toEqual(['staged+trusted', 'skipped', 'skipped']);
        expect(writes(npmCli)).toHaveLength(0);
        expect(report.expiresAt).toBeUndefined();
    });

    it('should fail a package on stage error and continue', async () => {
        const npmCli = new MemoryNpmCli({
            packages: { b: ['1.0.0'] },
            oidcPublished: ['b'],
            failures: { stagePublish: { a: new NpmCliError('stage boom') } },
        });
        const report = await setup(npmCli).run();

        expect(report.results[0]).toEqual({
            name: 'a',
            action: 'failed',
            reason: 'stage boom',
        });
        expect(report.results[2].action).toBe('staged+trusted');
        expect(npmCli.calls.some((c) => c.method === 'trustGithub' && c.name === 'a')).toBe(false);
    });

    it('should report staged when trust fails after staging', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                b: ['1.0.0'],
                c: ['1.0.0'],
            },
            oidcPublished: ['b', 'c'],
            failures: { trustGithub: { a: new NpmCliError('trust boom') } },
        });
        const report = await setup(npmCli).run();

        expect(report.results[0]).toEqual({
            name: 'a',
            action: 'staged',
            reason: 'trust boom',
        });
        expect(report.expiresAt).toBeUndefined();
    });

    it('should fail when the placeholder never appears', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                b: ['1.0.0'],
                c: ['1.0.0'],
            },
            oidcPublished: ['b', 'c'],
            stageVisibleAfterViews: Infinity,
        });
        const report = await setup(npmCli, {
            stageWaitTimeoutMs: 10000,
            stageWaitIntervalMs: 5000,
        }).run();

        expect(report.results[0].action).toBe('failed');
        expect(report.results[0].reason).toMatch(/did not appear within 10s/);
        expect(npmCli.calls.some((c) => c.method === 'trustGithub')).toBe(false);
    });

    it('should wait for a placeholder that appears later', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                b: ['1.0.0'],
                c: ['1.0.0'],
            },
            oidcPublished: ['b', 'c'],
            stageVisibleAfterViews: 2,
        });
        const { run, sleeps } = setup(npmCli, { stageWaitIntervalMs: 5000 });
        const report = await run();

        expect(report.results[0].action).toBe('staged+trusted');
        expect(sleeps).toContain(5000);
    });

    it('should use explicit repository, workflow and environment', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                b: ['1.0.0'],
                c: ['1.0.0'],
            },
            oidcPublished: ['b', 'c'],
        });
        const report = await setup(npmCli, {
            repository: 'x/y',
            workflow: 'other.yml',
            environment: 'prod',
            gitRemoteFn: async () => undefined,
        }).run();

        expect(report.repository).toBe('x/y');
        expect(report.workflow).toBe('other.yml');
        expect(writes(npmCli)[1].options).toEqual({
            repository: 'x/y',
            workflow: 'other.yml',
            environment: 'prod',
            registry: 'https://registry.npmjs.org/',
        });
    });

    it('should default to a 10s stage wait interval', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                b: ['1.0.0'],
                c: ['1.0.0'],
            },
            oidcPublished: ['b', 'c'],
            stageVisibleAfterViews: 1,
        });
        const { run, sleeps } = setup(npmCli);

        await run();

        expect(sleeps).toContain(10_000);
    });

    it('should detect dist/cli.mjs workflows with rootPackage false', async () => {
        const files = createFiles({
            '/p/package.json': JSON.stringify({
                name: 'monoship',
                private: true,
                workspaces: ['packages/*'],
            }),
            '/p/.github/workflows/release.yml': 'run: node ./dist/cli.mjs',
        });
        const report = await setup(new MemoryNpmCli(), { rootPackage: false }, files).run();

        expect(report.workflow).toBe('release.yml');
    });

    it('should fail an existing package when trust fails', async () => {
        const npmCli = new MemoryNpmCli({
            packages: {
                a: ['1.0.0'],
                b: ['1.0.0'],
                c: ['1.0.0'],
            },
            failures: { trustGithub: { b: new NpmCliError('nope') } },
        });
        const report = await setup(npmCli, { packages: ['b'] }).run();

        expect(report.results.find((r) => r.name === 'b')).toEqual({
            name: 'b',
            action: 'failed',
            reason: 'nope',
        });
    });

    it('should fail a staged package whose view keeps throwing and still trust the rest', async () => {
        const npmCli = new MemoryNpmCli({
            packages: { c: ['1.0.0'] },
            failures: { viewAfterStage: { a: new Error('boom') } },
        });
        const report = await setup(npmCli, { stageWaitTimeoutMs: 10, stageWaitIntervalMs: 5 }).run();

        expect(report.results.find((r) => r.name === 'a')?.action).toBe('failed');
        expect(report.results.find((r) => r.name === 'a')?.reason).toMatch(/did not appear/);
        expect(report.results.find((r) => r.name === 'b')?.action).toBe('staged+trusted');
    });

    describe('preflight', () => {
        it('should reject an invalid registry url', async () => {
            await expect(setup(new MemoryNpmCli(), { registry: 'not a url' }).run())
                .rejects.toThrow(/only registry.npmjs.org/);
        });

        async function expectReject(
            npmCli: MemoryNpmCli,
            options: TrustOptions,
            pattern: RegExp,
            files?: MemoryFileSystem,
        ) {
            await expect(setup(npmCli, options, files).run()).rejects.toThrow(pattern);
            expect(writes(npmCli)).toHaveLength(0);
        }

        it('should reject old npm', async () => {
            await expectReject(
                new MemoryNpmCli({ npmVersion: '11.14.0' }),
                {},
                /npm >= 11.15.0 is required/,
            );
        });

        it('should reject when not logged in', async () => {
            await expectReject(new MemoryNpmCli({ user: undefined }), {}, /run npm login/);
        });

        it('should wrap an npm that cannot run', async () => {
            const npmCli = new MemoryNpmCli();

            npmCli.version = async () => {
                throw new Error('spawn npm ENOENT');
            };
            await expectReject(npmCli, {}, /npm >= 11.15.0 is required but npm could not be run \(spawn npm ENOENT\)/);
        });

        it('should require --workflow when the file system cannot list directories', async () => {
            const files = createFiles();

            (files as { readDirectory?: unknown }).readDirectory = undefined;
            await expectReject(new MemoryNpmCli(), {}, /--workflow/, files);
        });

        it('should log repository and workflow after preflight', async () => {
            const lines: string[] = [];
            const logger = {
                info: (m: string) => {
                    lines.push(m);
                },
                success: () => {},
                warn: () => {},
                error: () => {},
            };

            await setup(new MemoryNpmCli(), { logger, dryRun: true }).run();
            expect(lines).toContain('repository: o/r');
            expect(lines).toContain('workflow: release.yml');
        });

        it('should reject other registries', async () => {
            await expectReject(
                new MemoryNpmCli(),
                { registry: 'https://npm.pkg.github.com' },
                /only registry.npmjs.org/,
            );
        });

        it('should reject a non-github remote', async () => {
            await expectReject(
                new MemoryNpmCli(),
                { gitRemoteFn: async () => 'https://gitlab.com/a/b.git' },
                /--repository/,
            );
        });

        it('should reject when no workflow matches', async () => {
            await expectReject(
                new MemoryNpmCli(),
                {},
                /--workflow/,
                createFiles({ '/p/.github/workflows/release.yml': 'run: echo' }),
            );
        });

        it('should reject several workflows and list them', async () => {
            const npmCli = new MemoryNpmCli();

            await expectReject(
                npmCli,
                {},
                /release\.yml.*two\.yml|two\.yml.*release\.yml/s,
                createFiles({ '/p/.github/workflows/two.yml': 'run: npx monoship' }),
            );
        });

        it('should reject unknown packages', async () => {
            await expectReject(new MemoryNpmCli(), { packages: ['unknown'] }, /--package unknown/);
        });
    });
});
