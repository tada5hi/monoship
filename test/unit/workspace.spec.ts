/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import { describe, expect, it } from 'vitest';
import { MemoryFileSystem } from '../../src/core/index.ts';
import { readWorkspace } from '../../src/workspace.ts';

function createFileSystem(rootContent?: string) {
    return new MemoryFileSystem({
        '/p/package.json': rootContent ?? JSON.stringify({ name: 'root', workspaces: ['packages/*'] }),
        '/p/packages/a/package.json': JSON.stringify({ name: 'a', version: '1.0.0' }),
    });
}

describe('readWorkspace', () => {
    it('should return workspace packages without root', async () => {
        const packages = await readWorkspace({
            cwd: '/p', 
            rootPackage: false, 
            fileSystem: createFileSystem(), 
        });

        expect(packages).toHaveLength(1);
        expect(packages[0].content.name).toBe('a');
    });

    it('should include root package first', async () => {
        const packages = await readWorkspace({
            cwd: '/p', 
            rootPackage: true, 
            fileSystem: createFileSystem(), 
        });

        expect(packages.map((p) => p.content.name)).toEqual(['root', 'a']);
    });

    it('should return empty array without workspaces and root', async () => {
        const fileSystem = createFileSystem(JSON.stringify({ name: 'root' }));

        expect(await readWorkspace({
            cwd: '/p', 
            rootPackage: false, 
            fileSystem, 
        })).toEqual([]);
    });

    it('should reject on invalid root JSON', async () => {
        const fileSystem = createFileSystem('{nope');

        await expect(readWorkspace({
            cwd: '/p', 
            rootPackage: false, 
            fileSystem, 
        }))
            .rejects.toThrow(/Invalid JSON in package.json/);
    });
});
