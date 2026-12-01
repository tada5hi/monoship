/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import { describe, expect, it } from 'vitest';
import { MemoryFileSystem } from '../../src/core/index.ts';
import {
    createPlaceholderStub,
    detectWorkflows,
    parseGitHubRepository,
    resolveStubAccess,
} from '../../src/trust/index.ts';

describe('parseGitHubRepository', () => {
    it('should parse supported remote url forms', () => {
        expect(parseGitHubRepository('https://github.com/tada5hi/hapic.git')).toBe('tada5hi/hapic');
        expect(parseGitHubRepository('https://github.com/tada5hi/hapic')).toBe('tada5hi/hapic');
        expect(parseGitHubRepository('git@github.com:chamvi/chamvi.git')).toBe('chamvi/chamvi');
        expect(parseGitHubRepository('ssh://git@github.com/chamvi/chamvi.git')).toBe('chamvi/chamvi');
        expect(parseGitHubRepository('git+https://github.com/tada5hi/monoship.git')).toBe('tada5hi/monoship');
    });

    it('should return undefined for non github hosts', () => {
        expect(parseGitHubRepository('https://gitlab.com/a/b.git')).toBeUndefined();
    });
});

describe('detectWorkflows', () => {
    it('should match workflows invoking monoship', () => {
        expect(detectWorkflows([
            { name: 'main.yml', content: 'run: npm test' },
            { name: 'release.yml', content: 'run: npx monoship' },
        ], {})).toEqual(['release.yml']);
    });

    it('should match the dist cli only for the monoship root package', () => {
        const files = [{ name: 'release.yml', content: 'run: node ./dist/cli.mjs' }];

        expect(detectWorkflows(files, { rootPackageName: 'monoship' })).toEqual(['release.yml']);
        expect(detectWorkflows(files, { rootPackageName: 'other' })).toEqual([]);
    });

    it('should only consider yml and yaml files', () => {
        expect(detectWorkflows([{ name: 'notes.txt', content: 'monoship' }], {})).toEqual([]);
    });
});

describe('createPlaceholderStub', () => {
    it('should build a minimal placeholder manifest', () => {
        const stub = createPlaceholderStub({
            name: '@x/a',
            version: '1.2.3',
            license: 'MIT',
            repository: 'r',
            dependencies: { y: '1' },
        });

        expect(stub.manifest).toEqual({
            name: '@x/a',
            version: '0.0.0-placeholder',
            description: 'Placeholder for trusted publishing setup.',
            license: 'MIT',
            repository: 'r',
            publishConfig: { access: 'public' },
        });
        expect(stub.readme).toContain('@x/a');
    });

    it('should omit license and repository when absent', () => {
        const stub = createPlaceholderStub({ name: 'a', version: '1.0.0' });

        expect(stub.manifest).not.toHaveProperty('license');
        expect(stub.manifest).not.toHaveProperty('repository');
    });
});

describe('resolveStubAccess', () => {
    it('should honor restricted publishConfig', () => {
        expect(resolveStubAccess({ name: '@x/a', publishConfig: { access: 'restricted' } })).toBe('restricted');
        expect(resolveStubAccess({ name: 'a' })).toBe('public');
    });
});

describe('MemoryFileSystem.readDirectory', () => {
    it('should list direct files and tolerate missing dirs', async () => {
        const fs = new MemoryFileSystem({
            '/p/.github/workflows/release.yml': 'x',
            '/p/.github/workflows/sub/deep.yml': 'x',
        });

        expect(await fs.readDirectory('/p/.github/workflows')).toEqual(['release.yml']);
        expect(await fs.readDirectory('/p/missing')).toEqual([]);
    });
});
