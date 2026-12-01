/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */


import type { PackageJson } from '../core/index.ts';
import type { StubSource } from './types.ts';


export function resolveStubAccess(manifest: StubSource): 'public' | 'restricted' {
    return manifest.publishConfig?.access === 'restricted' ? 'restricted' : 'public';
}

export function createPlaceholderStub(
    manifest: StubSource,
): { manifest: PackageJson; readme: string } {
    const stub: PackageJson = {
        name: manifest.name,
        version: '0.0.0-placeholder',
        description: 'Placeholder for trusted publishing setup.',
        ...(manifest.license ? { license: manifest.license } : {}),
        ...(manifest.repository ? { repository: manifest.repository } : {}),
        publishConfig: { access: resolveStubAccess(manifest) },
    };

    return {
        manifest: stub,
        readme: `# ${manifest.name}\n\nPlaceholder release that reserves the package name for trusted publishing setup.\n`,
    };
}
