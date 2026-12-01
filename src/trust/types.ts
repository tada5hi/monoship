/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import type { PackageJson } from '../core/index.ts';

export type WorkflowFile = {
    name: string;
    content: string;
};

export type DetectWorkflowsOptions = {
    rootPackageName?: string;
};

export type StubSource = Pick<PackageJson, 'name'> & Partial<PackageJson>;
