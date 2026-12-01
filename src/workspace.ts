/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */


import path from 'node:path';
import type { IFileSystem, Package, PackageJson } from './core/index.ts';
import type { ReadWorkspaceOptions } from './types.ts';
import { updatePackagesDependencies } from './package-dependency.ts';

async function readWorkspacePackages(
    workspace: string[],
    cwd: string,
    fileSystem: IFileSystem,
): Promise<Package[]> {
    const directories = await fileSystem.glob(workspace, {
        cwd,
        ignore: ['node_modules/**'],
    });

    const pkgs: Package[] = [];

    for (const directory of directories) {
        try {
            const raw = await fileSystem.readFile(
                path.posix.join(directory, 'package.json'),
            );
            const content: PackageJson = JSON.parse(raw);

            pkgs.push({
                path: directory,
                content,
            });
        } catch {
            // leave this unhandled.
        }
    }

    return pkgs;
}

export async function readWorkspace(options: ReadWorkspaceOptions): Promise<Package[]> {
    const {
        cwd, 
        rootPackage, 
        fileSystem, 
    } = options;

    const manifestPath = path.posix.join(cwd, 'package.json');
    const raw = await fileSystem.readFile(manifestPath);
    let pkg: PackageJson;

    try {
        pkg = JSON.parse(raw);
    } catch {
        throw new Error(`Invalid JSON in package.json at ${manifestPath}`);
    }

    if (
        !Array.isArray(pkg.workspaces) &&
        !rootPackage
    ) {
        return [];
    }

    const packages: Package[] = [];

    if (rootPackage) {
        packages.push({
            path: cwd,
            content: pkg,
        });
    }

    if (Array.isArray(pkg.workspaces)) {
        packages.push(...await readWorkspacePackages(pkg.workspaces, cwd, fileSystem));
    }

    updatePackagesDependencies(packages);

    return packages;
}
