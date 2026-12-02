/*
 * Copyright (c) 2026.
 * Author Peter Placzek (tada5hi)
 * For the full copyright and license information,
 * view the LICENSE file that was distributed with this source code.
 */

import type { PackageJson } from '../package/index.ts';

export type NpmCommandOptions = { registry: string };
export type NpmStageStub = { manifest: PackageJson; readme: string };
export type NpmStagePublishOptions = NpmCommandOptions & { tag: string; access: 'public' | 'restricted' };
export type NpmTrustGithubOptions = NpmCommandOptions & {
    repository: string;
    workflow: string;
    environment?: string;
};
export type NpmPackageInfo = {
    versions: string[];
    /** The `latest` version was published through trusted publishing (OIDC), so trust is already set up. */
    publishedByOidc: boolean;
};
export type NpmApprovalRequest = {
    packageName: string;
    action: string;
    url: string
};

export interface INpmCli {
    version(): Promise<string>;
    whoami(options: NpmCommandOptions): Promise<string>;
    /** Published versions and publisher; `undefined` when npm answers E404. */
    view(name: string, options: NpmCommandOptions): Promise<NpmPackageInfo | undefined>;
    stagePublish(stub: NpmStageStub, options: NpmStagePublishOptions): Promise<void>;
    trustGithub(name: string, options: NpmTrustGithubOptions): Promise<void>;
}
