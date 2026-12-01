/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import type { DetectWorkflowsOptions, WorkflowFile } from './types.ts';

export function detectWorkflows(
    files: WorkflowFile[],
    options: DetectWorkflowsOptions,
): string[] {
    const selfPublishing = options.rootPackageName === 'monoship';

    return files
        .filter((file) => /\.ya?ml$/.test(file.name))
        .filter((file) => /\bmonoship\b/.test(file.content) ||
            (selfPublishing && file.content.includes('dist/cli.mjs')))
        .map((file) => file.name);
}
